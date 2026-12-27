import type { Metadata } from "next";
import HistoryPlayView from "./HistoryPlayView";

export const metadata: Metadata = { title: "play history" };

export default function Page() {
  return <HistoryPlayView />;
}
