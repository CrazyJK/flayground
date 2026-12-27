import type { Metadata } from "next";
import HistoryShotView from "./HistoryShotView";

export const metadata: Metadata = { title: "shot history" };

export default function Page() {
  return <HistoryShotView />;
}
