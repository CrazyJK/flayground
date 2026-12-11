/**
 * 서버 없이 목록 수집 잡을 실행하는 명령줄 진입점.
 *
 * 실행: yarn crawl:collect [--max-pages N]   (N 기본 10, 1~50)
 * stdout: 페이지마다 `page <n>: <items> items, new <n>, known <n>` 한 줄,
 *         오류면 `ERROR <메시지>` 한 줄, 마지막 줄은
 *         `RESULT status=<done|error> pages=<n> collected=<n> new=<n> stopped=<empty|known|maxPages|error>`.
 *         서비스 로그는 stdout 을 깨끗이 두기 위해 stderr 로 보낸다.
 * 종료 코드: 성공 0, 실패 1.
 *
 * 크롬 전용 프로필은 한 프로세스만 열 수 있으므로 flay-web 서버가 꺼져 있을 때 쓴다.
 */
import { closeBrowser } from '../src/services/browser-fetch.service';
import { runCollect } from '../src/services/crawling.service';
import { crawlingRepository } from '../src/sources/crawling-repository';

const USAGE = 'usage: yarn crawl:collect [--max-pages N]   (N: 1~50, default 10)';

// 서비스 로그(console.log/info/warn)는 stderr 로 — stdout 은 진행·결과 줄만
console.log = console.info = console.warn = (...args: unknown[]) => console.error(...args);
const out = (line: string) => process.stdout.write(line + '\n');

/**
 * 인자를 해석해 maxPages 를 돌려준다.
 * @param argv 명령줄 인자(node·스크립트 경로 제외)
 * @returns maxPages, 또는 --help 면 'help'
 */
function parseArgs(argv: string[]): number | 'help' {
  let maxPages = 10;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') return 'help';
    let value: string | undefined;
    if (arg === '--max-pages') value = argv[++i];
    else if (arg.startsWith('--max-pages=')) value = arg.slice('--max-pages='.length);
    else throw new Error(`알 수 없는 인자: ${arg}`);
    maxPages = Number(value);
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 50) throw new Error(`--max-pages 는 1~50 정수여야 합니다: ${value}`);
  }
  return maxPages;
}

/**
 * 인자 해석 → 수집 실행 → 결과 출력 → 크롬·DB 정리.
 */
async function main(): Promise<void> {
  let maxPages: number | 'help';
  try {
    maxPages = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(USAGE);
    out(`ERROR ${(e as Error).message}`);
    out('RESULT status=error pages=0 collected=0 new=0 stopped=error');
    process.exitCode = 1;
    return;
  }
  if (maxPages === 'help') {
    out(USAGE);
    return;
  }

  try {
    crawlingRepository.init();
    const status = await runCollect(maxPages, (r) => out(`page ${r.page}: ${r.items} items, new ${r.inserted}, known ${r.known}`));
    if (status.status === 'error') out(`ERROR ${status.error}`);
    out(`RESULT status=${status.status} pages=${status.page} collected=${status.collected} new=${status.newCount} stopped=${status.status === 'error' ? 'error' : status.stoppedReason}`);
    process.exitCode = status.status === 'done' ? 0 : 1;
  } catch (e) {
    out(`ERROR ${(e as Error).message}`);
    out('RESULT status=error pages=0 collected=0 new=0 stopped=error');
    process.exitCode = 1;
  } finally {
    await closeBrowser();
    crawlingRepository.close();
  }
}

void main();
