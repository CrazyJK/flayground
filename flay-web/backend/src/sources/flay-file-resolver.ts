import fs from 'fs';
import path from 'path';

/** 파일명 파싱 결과 */
export interface FlayFileResult {
  valid: boolean;
  studio: string;
  opus: string;
  title: string;
  actress: string;
  release: string;
  filePath: string;
}

/** 릴리스 날짜 유효성 검증 정규식 (Ground.Format.Date.RELEASE_DATE_PATTERN 대응) */
const RELEASE_DATE_PATTERN = /^((2000|2400|2800|(19|2[0-9](0[48]|[2468][048]|[13579][26])))\.02\.29)$|^(((19|2[0-9])[0-9]{2})\.02\.(0[1-9]|1[0-9]|2[0-8]))$|^(((19|2[0-9])[0-9]{2})\.(0[13578]|10|12)\.(0[1-9]|[12][0-9]|3[01]))$|^(((19|2[0-9])[0-9]{2})\.(0[469]|11)\.(0[1-9]|[12][0-9]|30))$/;

/**
 * 두 경로가 디스크의 같은 파일(또는 폴더)을 가리키는지 확인한다.
 * NTFS 는 대소문자를 구분하지 않아 문자열 비교로는 알 수 없으므로 장치·파일 번호로 비교한다.
 * @param a 경로
 * @param b 경로
 * @returns 둘 다 존재하고 같은 파일이면 true
 */
export function isSameFile(a: string, b: string): boolean {
  // 파일 번호가 64비트라 number 로 받으면 정밀도를 잃는다
  const statA = fs.statSync(a, { bigint: true, throwIfNoEntry: false });
  const statB = fs.statSync(b, { bigint: true, throwIfNoEntry: false });
  return !!statA && !!statB && statA.dev === statB.dev && statA.ino === statB.ino;
}

/**
 * 파일명을 `[studio][opus][title][actress][release].ext` 패턴으로 파싱한다.
 * Java FlayFileResolver.resolve() 대응
 * @param filePath 파일 절대 경로
 */
export function resolveFlayFile(filePath: string): FlayFileResult {
  const fileName = path.basename(filePath);
  const baseName = fileName.replace(/\.[^.]+$/, ''); // 확장자 제거
  const parts = baseName.split(']');

  if (parts.length < 5) {
    return { valid: false, studio: '', opus: '', title: '', actress: '', release: '', filePath };
  }

  const studio = parts[0].replace('[', '').trim();
  const opus = parts[1].replace('[', '').trim();
  const title = parts[2].replace('[', '').trim();
  const actress = parts[3].replace('[', '').trim();
  const release = parts[4].replace('[', '').replace(/-/g, '.').replace(/,/g, '.').trim();

  if (!studio) console.warn(`[FlayFileResolver] studio 패턴 오류: ${fileName}`);
  if (!opus) console.warn(`[FlayFileResolver] opus 패턴 오류: ${fileName}`);
  if (!title) console.warn(`[FlayFileResolver] title 패턴 오류: ${fileName}`);
  if (actress.includes('.') || actress.includes(',,')) console.info(`[FlayFileResolver] actress 패턴 의심: ${fileName}`);
  if (!RELEASE_DATE_PATTERN.test(release)) console.warn(`[FlayFileResolver] release 패턴 오류: ${fileName}`);

  // 파일명 정규화 (rename) - Java에서는 자동 rename 하지만, Node에서도 동일하게 처리
  const ext = path.extname(fileName).substring(1).toLowerCase();
  // 다섯 번째 대괄호 뒤의 꼬리표(번호, [1080p] 등)는 ']' 까지 그대로 보존한다
  const extra = parts.slice(5).join(']').trim();
  const normalizedFilename = `[${studio}][${opus}][${title}][${actress}][${release}]${extra}.${ext}`;

  if (fileName !== normalizedFilename) {
    const destPath = path.join(path.dirname(filePath), normalizedFilename);
    // renameSync 는 대상을 덮어쓰므로 다른 파일이 이미 있으면 그대로 둔다(대소문자만 바뀌는 경우는 같은 파일)
    if (fs.existsSync(destPath) && !isSameFile(filePath, destPath)) {
      console.warn(`[FlayFileResolver] 대상 파일이 이미 있어 rename 생략: ${fileName} => ${normalizedFilename}`);
      return { valid: true, studio, opus, title, actress, release, filePath };
    }
    try {
      fs.renameSync(filePath, destPath);
      console.info(`[FlayFileResolver] rename: ${fileName} => ${normalizedFilename}`);
      return { valid: true, studio, opus, title, actress, release, filePath: destPath };
    } catch (err: any) {
      console.error(`[FlayFileResolver] rename 실패: ${fileName} => ${normalizedFilename}`, err.message);
    }
  }

  return { valid: true, studio, opus, title, actress, release, filePath };
}
