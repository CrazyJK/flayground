import compression from 'compression';
import cors from 'cors';
import express from 'express';
import fs from 'fs';
import https from 'https';
import path from 'path';
import swaggerUi from 'swagger-ui-express';
import { fileURLToPath } from 'url';

import { config } from './config';
import { isAllowedOrigin } from './middleware/cors-origin';
import { HttpError, errorHandler } from './middleware/error-handler';
import { createFileLogger } from './middleware/logger';
import { startDirectoryWatcher } from './services/directory-watcher';
import { initWebPush } from './services/web-push.service';
import { crawlingRepository } from './sources/crawling-repository';
import { financialNoteRepository } from './sources/financial-note-repository';
import { loadAllFlaySources } from './sources/flay-source';
import { historyRepository } from './sources/history-repository';
import { imageSource } from './sources/image-source';
import { loadAllInfoSources } from './sources/info-sources';
import { pushSubscriptionRepo } from './sources/push-subscription-repo';
import { swaggerSpec } from './swagger';

// 라우트
import actressRoutes from './routes/actress.routes';
import attachRoutes from './routes/attach.routes';
import batchRoutes from './routes/batch.routes';
import crawlingRoutes from './routes/crawling.routes';
import downloadRoutes from './routes/download.routes';
import financialNoteRoutes from './routes/financial-note.routes';
import flayArchiveRoutes from './routes/flay-archive.routes';
import flayRoutes from './routes/flay.routes';
import groundRoutes from './routes/ground.routes';
import historyRoutes from './routes/history.routes';
import imageRoutes from './routes/image.routes';
import memoRoutes from './routes/memo.routes';
import pushRoutes from './routes/push.routes';
import sseRoutes from './routes/sse.routes';
import staticFileRoutes from './routes/static-file.routes';
import stockPriceRoutes from './routes/stock-price.routes';
import streamRoutes from './routes/stream.routes';
import studioRoutes from './routes/studio.routes';
import tagGroupRoutes from './routes/tag-group.routes';
import tagRoutes from './routes/tag.routes';
import todayisRoutes from './routes/todayis.routes';
import videoRoutes from './routes/video.routes';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_PREFIX = '/api/v1';

/**
 * Express 앱을 생성하고 미들웨어, 라우트를 등록한다.
 */
function createApp(): express.Application {
  const app = express();

  // 미들웨어 (SSE 경로는 compression 제외: 버퍼링으로 인해 이벤트가 전달되지 않음)
  app.use(
    compression({
      filter: (req, res) => {
        // 필터는 응답 헤더를 쓸 때 실행되어 req.path 가 라우터 기준이므로 originalUrl 로 비교한다
        if (req.originalUrl.split('?')[0] === `${API_PREFIX}/sse`) return false;
        return compression.filter(req, res);
      },
    }) as unknown as express.RequestHandler
  );
  app.use(cors({ origin: (origin, callback) => callback(null, isAllowedOrigin(origin)) }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(createFileLogger());

  // 정적 파일 서빙
  const wwwDistPath = path.resolve(__dirname, '..', '..', 'frontend', 'dist');
  const wwwPublicPath = path.resolve(__dirname, '..', '..', 'frontend', 'public');

  // 루트 정적 파일 (index.html, manifest.webmanifest, service-worker.js 등)
  if (fs.existsSync(wwwPublicPath)) {
    app.use(express.static(wwwPublicPath));
  }

  // webpack 빌드 결과 (/dist/*)
  if (fs.existsSync(wwwDistPath)) {
    app.use('/dist', express.static(wwwDistPath, { etag: false, lastModified: false, cacheControl: false }));
  }

  // API 라우트 등록
  app.use(API_PREFIX, flayRoutes);
  app.use(API_PREFIX, flayArchiveRoutes);
  app.use(API_PREFIX, streamRoutes);
  app.use(API_PREFIX, videoRoutes);
  app.use(API_PREFIX, actressRoutes);
  app.use(API_PREFIX, tagRoutes);
  app.use(API_PREFIX, tagGroupRoutes);
  app.use(API_PREFIX, studioRoutes);
  app.use(API_PREFIX, historyRoutes);
  app.use(API_PREFIX, imageRoutes);
  app.use(API_PREFIX, staticFileRoutes);
  app.use(API_PREFIX, sseRoutes);
  app.use(API_PREFIX, groundRoutes);
  app.use(API_PREFIX, todayisRoutes);
  app.use(API_PREFIX, batchRoutes);
  app.use(API_PREFIX, memoRoutes);
  app.use(API_PREFIX, attachRoutes);
  app.use(API_PREFIX, crawlingRoutes);
  app.use(API_PREFIX, downloadRoutes);
  app.use(API_PREFIX, pushRoutes);
  app.use(API_PREFIX, financialNoteRoutes);
  app.use(API_PREFIX, stockPriceRoutes);

  // Swagger UI
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app.use('/api-docs', swaggerUi.serve as any, swaggerUi.setup(swaggerSpec, { explorer: true }) as any);
  app.get('/api-docs.json', (_req, res) => res.json(swaggerSpec));

  // 헬스체크
  app.get(`${API_PREFIX}/health`, (_req, res) => {
    res.json({ status: 'UP', timestamp: new Date().toISOString() });
  });

  // 404 catch-all: 매칭되지 않는 모든 요청
  app.use((_req, _res, next) => {
    next(new HttpError(404, 'Not Found'));
  });

  // 글로벌 에러 핸들러 (라우트 등록 후 마지막에 위치)
  app.use(errorHandler);

  return app;
}

/**
 * HTTPS/HTTP2 서버를 시작한다.
 * 인증서가 없으면 HTTP로 폴백한다.
 */
function startServer(app: express.Application): void {
  const { port, http2: useHttp2 } = config.server;

  const certDir = path.resolve(__dirname, '..', '..', '..', '.cert');
  const keyPath = path.join(certDir, 'kamoru.jk.key');
  const certPath = path.join(certDir, 'kamoru.jk.pem');

  const hasCert = fs.existsSync(keyPath) && fs.existsSync(certPath);

  if (hasCert) {
    const sslOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
      allowHTTP1: true, // HTTP/1.1 폴백 허용
    };

    if (useHttp2) {
      // HTTPS + TLS (Express는 http2 모듈과 호환되지 않으므로 https로 서빙, HTTP/2는 리버스 프록시에서 처리)
      const server = https.createServer(sslOptions, app);
      server.listen(port, () => {
        console.log(`[Flay Ground] HTTPS 서버 시작: https://flay.kamoru.jk${port === 443 ? '' : ':' + port}`);
        console.log(`[Flay Ground] API: https://flay.kamoru.jk${port === 443 ? '' : ':' + port}${API_PREFIX}`);
      });
    } else {
      // HTTPS (HTTP/1.1)
      const server = https.createServer(sslOptions, app);
      server.listen(port, () => {
        console.log(`[Flay Ground] HTTPS 서버 시작: https://flay.kamoru.jk${port === 443 ? '' : ':' + port}`);
      });
    }
  } else {
    // HTTP 폴백 (인증서 없을 때)
    console.warn('[Flay Ground] 인증서를 찾을 수 없습니다. HTTP 모드로 시작합니다.');
    app.listen(port, () => {
      console.log(`[Flay Ground] HTTP 서버 시작: http://flay.kamoru.jk${port === 80 ? '' : ':' + port}`);
    });
  }
}

// 데이터 소스 로드 + 앱 시작
function bootstrap(): void {
  // 1. Info Sources 로드 (video, actress, tag, studio, tagGroup)
  loadAllInfoSources();

  // 2. History 로드 (CSV)
  historyRepository.load();

  // 3. Flay Sources 로드 (파일시스템 스캔, Info Sources 참조)
  loadAllFlaySources();

  // 4. Image 로드
  imageSource.load();

  // 5. Push Subscription DB 초기화
  pushSubscriptionRepo.init();

  // 5-1. FinancialNote DB 초기화
  financialNoteRepository.init();

  // 5-2. Crawling DB 초기화
  crawlingRepository.init();

  // 6. Web Push 초기화
  initWebPush();

  // 7. Express 앱 생성 및 서버 시작
  const app = createApp();
  startServer(app);

  // 8. 디렉토리 감시 시작
  startDirectoryWatcher();

  // 이미지 변경 감시 (30초마다)
  setInterval(() => imageSource.checkAndReload(), 30_000);
}

bootstrap();
