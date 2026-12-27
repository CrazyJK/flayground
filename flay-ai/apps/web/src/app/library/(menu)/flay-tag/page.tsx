import type { Metadata } from "next";
import FlayTagView from "./FlayTagView";

export const metadata: Metadata = { title: "flay tag" };

export default function Page() {
  return <FlayTagView />;
}
