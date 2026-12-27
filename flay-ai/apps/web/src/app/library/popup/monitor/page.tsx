import type { Metadata } from "next";
import MonitorPopup from "./MonitorPopup";

export const metadata: Metadata = { title: "Monitor" };

export default function Page() {
  return <MonitorPopup />;
}
