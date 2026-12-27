import type { Metadata } from "next";
import GirlsView from "./GirlsView";

export const metadata: Metadata = { title: "girls" };

export default function Page() {
  return <GirlsView />;
}
