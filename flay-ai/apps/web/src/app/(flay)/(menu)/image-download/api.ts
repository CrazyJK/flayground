import { sendJson } from "../../_lib/client";

export interface PageDownload {
  localPath: string;
  message: string;
  result: boolean;
  /** 저장한 파일 경로 */
  imageFiles: string[];
  /** 페이지에서 찾은 그림 주소 */
  imageUrls: string[];
}

/** 페이지의 그림을 서버 PC 의 폴더로 내려받는다 */
export const downloadPageImages = (params: URLSearchParams) =>
  sendJson<PageDownload>("POST", `/images/page-download?${params}`, {});
