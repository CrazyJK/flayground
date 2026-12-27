import type { Metadata } from "next";
import FlayCardPopup from "./FlayCardPopup";

export const metadata: Metadata = { title: "Flay" };

export default function Page() {
  return <FlayCardPopup />;
}
