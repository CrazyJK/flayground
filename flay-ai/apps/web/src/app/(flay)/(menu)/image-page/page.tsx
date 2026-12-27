import type { Metadata } from "next";
import ImagePageView from "./ImagePageView";

export const metadata: Metadata = { title: "Image Page" };

/** 사진을 여러 방식으로 보는 화면 */
export default function Page() {
  return <ImagePageView />;
}
