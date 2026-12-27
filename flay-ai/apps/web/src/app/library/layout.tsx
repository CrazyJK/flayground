import ClientOnly from "./_components/ClientOnly";
import EventBridge from "./_components/EventBridge";
import Overlays from "./_components/Overlays";
import VideoLayer from "./_components/VideoLayer";
import WindowPosition from "./_components/WindowPosition";
import "./library.css";

/** 라이브러리 화면·창 공통 — 실시간 알림, 대화상자, 겹쳐 재생하는 영상 */
export default function LibraryLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="lib">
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
