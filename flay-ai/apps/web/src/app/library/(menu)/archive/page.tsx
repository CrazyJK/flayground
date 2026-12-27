import type { Metadata } from "next";
import ArchiveView from "./ArchiveView";

export const metadata: Metadata = { title: "flay archive" };

export default function Page() {
  return <ArchiveView />;
}
