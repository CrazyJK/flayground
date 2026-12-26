import { Request, Response } from 'express';
import fs from 'fs';
import { pipeline } from 'stream';

/** 해석한 바이트 범위(양 끝 포함) */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Range 헤더를 파일 크기에 맞춰 해석한다. 여러 범위는 첫 번째만 쓴다.
 * @param header Range 요청 헤더 값
 * @param size 파일 크기(바이트)
 * @returns 보낼 범위. 헤더가 없거나 형식이 잘못되어 무시해야 하면 null, 범위가 파일 밖이면 'unsatisfiable'
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  const match = header?.match(/^bytes=\s*(\d*)\s*-\s*(\d*)/);
  if (!match) return null;
  const [, first, last] = match;

  // 접미 범위(bytes=-N): 끝에서 N 바이트
  if (!first) {
    if (!last) return null;
    const length = Math.min(Number(last), size);
    return length > 0 ? { start: size - length, end: size - 1 } : 'unsatisfiable';
  }

  const start = Number(first);
  if (last && Number(last) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: last ? Math.min(Number(last), size - 1) : size - 1 };
}

/**
 * 파일 스트림을 응답으로 보낸다. 읽기 오류나 클라이언트 끊김이 나면 원본 스트림과 응답을 함께 정리한다.
 * @param res 응답(상태 코드·헤더는 호출 전에 정한다)
 * @param filePath 파일 경로
 * @param range 보낼 바이트 범위(생략하면 전체)
 * @returns 없음
 */
export function pipeFile(res: Response, filePath: string, range?: ByteRange): void {
  pipeline(fs.createReadStream(filePath, range), res, (err) => {
    // 영상 탐색 등으로 클라이언트가 먼저 끊는 것은 정상 흐름이라 남기지 않는다
    if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error(`[Stream] 전송 실패: ${filePath} - ${err.message}`);
    }
  });
}

/**
 * 파일을 Range 요청에 맞춰(200·206·416) 전송한다.
 * @param req 요청
 * @param res 응답
 * @param filePath 존재하는 파일 경로
 * @param contentType 응답 Content-Type
 * @returns 없음
 */
export function sendFileWithRange(req: Request, res: Response, filePath: string, contentType: string): void {
  const fileSize = fs.statSync(filePath).size;
  const range = parseRange(req.headers.range, fileSize);

  if (range === 'unsatisfiable') {
    res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
    res.end();
  } else if (range) {
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': range.end - range.start + 1,
      'Content-Type': contentType,
    });
    pipeFile(res, filePath, range);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
    });
    pipeFile(res, filePath);
  }
}
