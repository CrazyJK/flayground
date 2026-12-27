import type { Metadata } from "next";
import FlayPlayView from "./FlayPlayView";

export const metadata: Metadata = { title: "flay play" };

export default function Page() {
  return <FlayPlayView />;
}
