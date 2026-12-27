import type { Metadata } from "next";
import TagsView from "./TagsView";

export const metadata: Metadata = { title: "Tags" };

export default function Page() {
  return <TagsView />;
}
