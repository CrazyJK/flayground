import type { Metadata } from "next";
import ActressView from "./ActressView";

export const metadata: Metadata = { title: "actress" };

export default function Page() {
  return <ActressView />;
}
