import type { Metadata } from "next";
import FlayOneView from "./FlayOneView";

export const metadata: Metadata = { title: "flay one" };

export default function Page() {
  return <FlayOneView />;
}
