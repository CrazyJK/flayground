import type { Metadata } from "next";
import PlayRecordView from "./PlayRecordView";

export const metadata: Metadata = { title: "재생 기록" };

export default function Page() {
  return <PlayRecordView />;
}
