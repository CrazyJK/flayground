import type { Metadata } from "next";
import StatisticsView from "./StatisticsView";

export const metadata: Metadata = { title: "statistics" };

export default function Page() {
  return <StatisticsView />;
}
