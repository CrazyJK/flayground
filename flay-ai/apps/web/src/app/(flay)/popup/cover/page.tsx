import type { Metadata } from "next";
import CoverPopup from "./CoverPopup";

export const metadata: Metadata = { title: "Cover" };

export default function Page() {
  return <CoverPopup />;
}
