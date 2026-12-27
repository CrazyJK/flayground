import type { Metadata } from "next";
import ImageDownloadView from "./ImageDownloadView";

export const metadata: Metadata = { title: "Image Downloader" };

/** 웹 페이지의 그림을 한꺼번에 내려받는 화면 */
export default function Page() {
  return <ImageDownloadView />;
}
