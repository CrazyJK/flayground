import type { Metadata } from "next";
import FlayGridView from "./FlayGridView";

export const metadata: Metadata = { title: "flay grid" };

export default function Page() {
  return <FlayGridView />;
}
