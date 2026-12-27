import type { Metadata } from "next";
import StudioPopup from "./StudioPopup";

export const metadata: Metadata = { title: "Studio" };

export default function Page() {
  return <StudioPopup />;
}
