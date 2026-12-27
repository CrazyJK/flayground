import type { Metadata } from "next";
import FlayAllView from "./FlayAllView";

export const metadata: Metadata = { title: "flay all" };

export default function Page() {
  return <FlayAllView />;
}
