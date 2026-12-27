import type { Metadata } from "next";
import FlayFlixView from "./FlayFlixView";

export const metadata: Metadata = { title: "flay flix" };

export default function Page() {
  return <FlayFlixView />;
}
