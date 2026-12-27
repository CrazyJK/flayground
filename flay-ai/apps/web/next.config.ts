import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 다른 주소로 저장돼 있을 수 있는 화면 — 북마크·외부 링크를 지금 화면으로 넘긴다.
  // 정적 파일로 서빙할 때는 apps/flay/web.py 가 같은 일을 한다.
  async redirects() {
    const moved = (source: string, destination: string) => ({
      source,
      destination,
      permanent: true,
    });
    const video = ["stabilize", "enhance", "showcase"];
    const ai = "admin|agent|diary|face|image|labels|studio|subtitle|talk";
    return [
      ...video.map((p) => moved(`/${p}`, "/ai/studio/video")),
      moved("/ico", "/ai/studio/ico"),
      moved(`/:page(${ai})/:rest*`, "/ai/:page/:rest*"),
    ];
  },
};

export default nextConfig;
