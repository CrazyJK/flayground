import type { Metadata } from "next";
import DashboardView from "./dashboard/DashboardView";

export const metadata: Metadata = { title: "dashboard" };

export default function Page() {
  return <DashboardView />;
}
