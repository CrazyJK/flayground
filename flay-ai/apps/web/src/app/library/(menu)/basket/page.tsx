import type { Metadata } from "next";
import BasketView from "./BasketView";

export const metadata: Metadata = { title: "flay basket" };

export default function Page() {
  return <BasketView />;
}
