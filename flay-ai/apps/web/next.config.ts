import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

/**
 * 빌드하면 정적 파일(`out/`)을 만들어 Flay 서버(apps/flay)가 내주고, 개발할 때는 next dev 가 직접 내준다.
 * @param phase Next.js 가 알려 주는 실행 단계
 */
export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD)
    // 화면을 내준 서버가 Flay API 도 맡으므로 주소 없이 같은 곳으로 부른다
    return { output: "export", env: { NEXT_PUBLIC_FLAY_API: "" } };
  return {
    // AI 도구용 안내 파일(AGENTS.md)을 만들지 않는다 — 지침은 CLAUDE.md 에 둔다
    agentRules: false,
    experimental: { agentUpgrade: false },
    // 개발 모드의 Flay 서버(apps/flay/web_dev.py)가 이 주소로 받은 요청을 넘겨 온다
    allowedDevOrigins: ["flay.kamoru.jk"],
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
}
