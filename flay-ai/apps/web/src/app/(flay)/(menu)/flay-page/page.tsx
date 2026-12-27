import type { Metadata } from "next";
import FlayPageView from "./FlayPageView";

export const metadata: Metadata = { title: "flay page" };

export default function Page() {
  return <FlayPageView />;
}
