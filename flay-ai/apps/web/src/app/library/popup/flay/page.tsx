import type { Metadata } from "next";
import FlayPopup from "./FlayPopup";

export const metadata: Metadata = { title: "Flay" };

export default function Page() {
  return <FlayPopup />;
}
