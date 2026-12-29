import { Hachi_Maru_Pop, Poor_Story } from "next/font/google";
import ClientOnly from "./_components/ClientOnly";
import EventBridge from "./_components/EventBridge";
import Overlays from "./_components/Overlays";
import VideoLayer from "./_components/VideoLayer";
import WindowPosition from "./_components/WindowPosition";
import "./flay.css";

// 손글씨 글꼴 — 한글은 Poor Story, 일본어는 Hachi Maru Pop. 빌드할 때 받아 두므로 볼 때는 외부 요청이 없다.
// subsets 를 비우고 preload 를 꺼서, 화면에 나온 글자가 든 조각만 내려받는다.
const poorStory = Poor_Story({
  weight: "400",
  display: "swap",
  variable: "--font-poor-story",
  preload: false,
});
const hachiMaruPop = Hachi_Maru_Pop({
  weight: "400",
  display: "swap",
  variable: "--font-hachi-maru-pop",
  preload: false,
});

/** Flay 화면·창 공통 — 실시간 알림, 대화상자, 겹쳐 재생하는 영상 */
export default function FlayLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${poorStory.variable} ${hachiMaruPop.variable} flay`}>
      <ClientOnly>
        {children}
        <VideoLayer />
        <Overlays />
        <EventBridge />
        <WindowPosition />
      </ClientOnly>
    </div>
  );
}
