import type { Metadata } from "next";
import TagPopup from "./TagPopup";

export const metadata: Metadata = { title: "Tag" };

export default function Page() {
  return <TagPopup />;
}
