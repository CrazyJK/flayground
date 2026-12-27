import type { Metadata } from "next";
import FlayPackView from "./FlayPackView";

export const metadata: Metadata = { title: "flay pack" };

export default function Page() {
  return <FlayPackView />;
}
