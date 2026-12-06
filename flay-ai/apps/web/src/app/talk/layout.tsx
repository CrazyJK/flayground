// 대화 화면도 일기와 같은 무드(.diary-mood 색조 + 손글씨체)를 쓴다 — 일기 레이아웃을 그대로 재사용한다.
import DiaryLayout from "../diary/layout";

/** /talk 이하에 일기 무드 래퍼를 적용한다. */
export default function TalkLayout({ children }: { children: React.ReactNode }) {
  return <DiaryLayout>{children}</DiaryLayout>;
}
