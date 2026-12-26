import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { Flay, FlayFiles } from '../domain/flay';
import { HttpError } from '../middleware/error-handler';
import { isSameFile } from '../sources/flay-file-resolver';
import { isSubtitlesFile, isVideoFile } from '../sources/flay-source';

/**
 * Flay 파일 핸들러.
 * 파일 이동, 복사, 삭제, 이름 변경 등 파일 시스템 조작을 담당한다.
 * Java FlayFileHandler 대응
 */

/**
 * Flay의 전체 파일명을 생성한다.
 * [studio][opus][title][actress][release] 형식
 */
export function getFullname(flay: Flay): string {
  const actress = flay.actressList.join(',');
  return `[${flay.studio}][${flay.opus}][${flay.title}][${actress}][${flay.release}]`;
}

/** Windows 파일명에 쓸 수 없는 문자. 경로 구분자가 포함되어 다른 폴더로 벗어나는 이름도 걸러진다 */
const FORBIDDEN_FILENAME_CHARS = /[\\/:*?"<>|]/;

/** `[studio][opus][title][actress][release]번호.확장자` 형식의 파일명 */
const NUMBERED_FILENAME = /^(?:\[[^\]]*\]){5}(\d*)\.[^.]+$/;

/**
 * 파일명 끝의 번호를 구한다.
 * @param filePath 파일 경로
 * @returns 번호. 번호가 없으면 0, Flay 파일명 형식이 아니면 Infinity
 */
function getFileNumber(filePath: string): number {
  const match = NUMBERED_FILENAME.exec(path.basename(filePath));
  return match ? Number(match[1]) : Infinity;
}

/**
 * 여러 파일의 이름을 한 묶음으로 변경한다. 다른 파일을 덮어쓰지 않으며, 하나라도 실패하면 이미 바꾼 이름을 되돌린다.
 * @param pairs 원본·대상 경로 목록
 */
function renameFiles(pairs: { from: string; to: string }[]): void {
  // 번호를 다시 매길 때처럼 대상 이름을 묶음 안의 다른 파일이 쓰고 있을 수 있으면 임시 이름을 거친다
  const viaTemp = pairs.length > 1 && pairs.some(({ to }) => fs.existsSync(to));
  const steps = viaTemp ? [...pairs.map(({ from, to }) => ({ from, to: `${to}.renaming` })), ...pairs.map(({ to }) => ({ from: `${to}.renaming`, to }))] : pairs;
  const done: typeof steps = [];

  for (const step of steps) {
    try {
      if (fs.existsSync(step.to) && !isSameFile(step.from, step.to)) {
        throw new HttpError(409, `같은 이름의 파일이 이미 있습니다: ${step.to}`);
      }
      fs.renameSync(step.from, step.to);
      done.push(step);
      console.log(`[FileHandler] 이름변경: ${path.basename(step.from)} -> ${path.basename(step.to)}`);
    } catch (err: any) {
      for (const { from, to } of done.reverse()) {
        try {
          fs.renameSync(to, from);
        } catch (undoErr: any) {
          console.error(`[FileHandler] 이름 되돌리기 실패: ${to} -> ${from}: ${undoErr.message}`);
        }
      }
      if (err instanceof HttpError) throw err;
      throw new Error(`이름 변경 실패: ${step.from} -> ${step.to}: ${err.message}`);
    }
  }
}

/**
 * Flay의 모든 파일 이름을 변경한다. 파일 이름이 모두 바뀐 뒤에만 Flay 객체를 갱신한다.
 * Java FlayFileHandler.rename(Flay) 대응
 * @param flay 대상 Flay
 * @param changes 함께 바꿀 필드. 생략하면 현재 값으로 파일명만 정리한다
 */
export function renameFlay(flay: Flay, changes: Partial<Pick<Flay, 'studio' | 'title' | 'actressList' | 'release'>> = {}): void {
  const fullname = getFullname({ ...flay, ...changes });
  if (FORBIDDEN_FILENAME_CHARS.test(fullname)) {
    throw new HttpError(400, `파일명에 쓸 수 없는 문자가 있습니다: ${fullname}`);
  }

  const newFiles = { ...flay.files };
  const pairs: { from: string; to: string }[] = [];

  for (const key of Object.keys(newFiles) as (keyof FlayFiles)[]) {
    let fileCount = 0;
    const increaseCount = newFiles[key].length > 1;

    // 목록은 이름순(1, 10, 2…)이라 기존 번호순으로 놓고 다시 매긴다. 번호를 모르는 파일은 원래 순서대로 뒤에 둔다
    const fileList = newFiles[key]
      .map((filePath) => ({ filePath, number: getFileNumber(filePath) }))
      .sort((a, b) => (a.number === b.number ? 0 : a.number - b.number))
      .map(({ filePath }) => filePath);

    newFiles[key] = fileList.map((filePath) => {
      const tail = increaseCount ? `${++fileCount}` : '';
      const newPath = path.join(path.dirname(filePath), `${fullname}${tail}${path.extname(filePath)}`);
      if (filePath !== newPath) pairs.push({ from: filePath, to: newPath });
      return newPath;
    });
  }

  renameFiles(pairs);
  Object.assign(flay, changes);
  Object.assign(flay.files, newFiles);
}

/**
 * Flay의 studio, title, actressList, release를 변경하고 파일 이름을 변경한다.
 * Java FlayFileHandler.rename(Flay, String, String, List<String>, String) 대응
 */
export function renameFlayWith(flay: Flay, studio: string, title: string, actressList: string[], release: string): void {
  renameFlay(flay, { studio, title, actressList, release });
}

/**
 * Flay의 배우 목록만 변경하고 파일 이름을 변경한다. 같은 이름은 하나만 남긴다.
 */
export function renameFlayActress(flay: Flay, actressList: string[]): void {
  renameFlay(flay, { actressList: [...new Set(actressList)] });
}

/**
 * 파일을 지정된 디렉토리로 이동한다.
 * Java FlayFileHandler.moveFileToDirectory() 대응
 */
export async function moveFileToDirectory(filePath: string, destDir: string): Promise<void> {
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  const destPath = path.join(destDir, path.basename(filePath));

  // 폴더명 대소문자만 다른 경우 등 이미 그 자리에 있는 파일이면, 아래의 "대상이 있으면 소스 삭제"가 유일한 사본을 지운다
  if (isSameFile(filePath, destPath)) return;

  if (fs.existsSync(destPath)) {
    const srcSize = fs.statSync(filePath).size;
    const destSize = fs.statSync(destPath).size;
    if (srcSize <= destSize) {
      // 소스가 같거나 작으면 소스 삭제
      fs.unlinkSync(filePath);
      console.warn(`[FileHandler] 대상 파일 이미 존재, 소스 삭제: ${filePath}`);
      return;
    } else {
      // 소스가 크면 대상 삭제 후 재시도
      fs.unlinkSync(destPath);
      console.warn(`[FileHandler] 대상 파일이 작아 삭제 후 재이동: ${destPath}`);
    }
  }

  try {
    fs.renameSync(filePath, destPath);
  } catch (err: any) {
    if (err.code === 'EXDEV') {
      // 크로스 드라이브 이동은 복사 후 삭제. 동기 copyFileSync 는 수 GB 영상 한 편 동안 이벤트 루프를
      // 통째로 잡아 서버 전체가 멈추므로 비동기(libuv 스레드풀)로 복사한다.
      await fs.promises.copyFile(filePath, destPath);
      await fs.promises.unlink(filePath);
    } else {
      throw err;
    }
  }
}

/**
 * 파일을 삭제한다. recyclebin 설정에 따라 휴지통으로 이동할 수 있다.
 * Java FlayFileHandler.deleteFile() 대응
 */
export async function deleteFile(filePath: string): Promise<void> {
  if (fs.statSync(filePath).isDirectory()) {
    throw new Error('디렉토리는 삭제할 수 없습니다: ' + filePath);
  }

  if (config.flay.recyclebinUse) {
    const root = path.parse(filePath).root;
    const recycleBin = path.join(root, config.flay.recyclebin);
    await moveFileToDirectory(filePath, recycleBin);
    console.warn(`[FileHandler] 파일을 휴지통으로 이동: ${filePath} -> ${recycleBin}`);
  } else {
    fs.unlinkSync(filePath);
    console.warn(`[FileHandler] 파일 삭제: ${filePath}`);
  }
}

/**
 * Flay의 모든 파일을 지정된 폴더로 이동하고 flay.files 의 경로를 새 위치로 바꾼다.
 * Java FlayFileHandler.moveCoverDirectory() 대응
 * @param flay 대상 Flay
 * @param destDir 옮길 폴더(기본 coverPath)
 */
export async function moveCoverDirectory(flay: Flay, destDir: string = config.flay.coverPath): Promise<void> {
  for (const fileList of Object.values(flay.files) as string[][]) {
    for (let i = 0; i < fileList.length; i++) {
      await moveFileToDirectory(fileList[i], destDir);
      fileList[i] = path.join(destDir, path.basename(fileList[i]));
    }
  }
}

/**
 * 디스크 여유 공간을 확인한다.
 */
export function checkDiskSpace(diskPath: string, requiredBytes: number): boolean {
  // Node.js에서 직접 free space를 구하기 어려우므로 간략 처리
  // 실제 운영에서는 추가 구현 필요
  return true;
}

/**
 * 디렉토리가 비어있는지 확인한다.
 */
export function isEmptyDirectory(dirPath: string): boolean {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return false;
  return fs.readdirSync(dirPath).length === 0;
}

/**
 * 후보 파일들을 찾는다.
 * Java CandidatesProvider.find() 대응
 */
export function findCandidateFiles(): string[] {
  const candidateFiles: string[] = [];
  const dirs = [config.flay.candidatePath, config.flay.subtitlesPath];

  for (const dir of dirs) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;

    const files = listFilesRecursive(dir);
    const matched = files.filter((f) => isVideoFile(f) || isSubtitlesFile(f));
    console.log(`[Candidates] ${String(matched.length).padStart(5)} 파일    - ${dir}`);
    candidateFiles.push(...matched);
  }

  console.log(`[Candidates] ${String(candidateFiles.length).padStart(5)} candidates`);
  return candidateFiles;
}

/**
 * 파일명에서 품번을 찾는 정규식을 만든다. 하이픈 그대로(ABC-10), 없음(ABC10), 00(ABC0010) 세 형태를 찾고,
 * 뒤에 숫자가 이어지면 다른 품번이므로 제외한다.
 * @param opus 품번
 * @returns 대소문자를 구분하지 않는 정규식
 */
export function createOpusPattern(opus: string): RegExp {
  const forms = [opus, opus.replace('-', ''), opus.replace('-', '00')].map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(?:${forms.join('|')})(?!\\d)`, 'i');
}

/**
 * 후보 파일을 Flay에 매칭하여 candidate 리스트를 채운다.
 * Java CandidatesProvider.collect() 대응
 */
export function collectCandidates(flayList: Flay[]): Flay[] {
  const candidateFiles = findCandidateFiles();

  return flayList.filter((flay) => {
    // 후보 초기화
    flay.files.candidate = [];

    const opusPattern = createOpusPattern(flay.opus);

    let found = false;
    for (const file of candidateFiles) {
      if (opusPattern.test(path.basename(file))) {
        flay.files.candidate.push(file);
        found = true;
      }
    }
    return found;
  });
}

/**
 * 디렉토리 재귀 순회
 */
function listFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}
