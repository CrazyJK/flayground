import type { Metadata } from "next";
import ActressPopup from "./ActressPopup";

export const metadata: Metadata = { title: "Actress" };

export default function Page() {
  return <ActressPopup />;
}
