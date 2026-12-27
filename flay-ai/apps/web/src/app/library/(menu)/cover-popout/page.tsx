import type { Metadata } from "next";
import CoverPopoutView from "./CoverPopoutView";

export const metadata: Metadata = { title: "cover pop" };

export default function Page() {
  return <CoverPopoutView />;
}
