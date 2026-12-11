import type { Metadata } from "next";

export const metadata: Metadata = { title: "영상 등록" };

/** /crawl/register 의 창 제목을 정한다. */
export default function CrawlRegisterLayout({ children }: { children: React.ReactNode }) {
  return children;
}
