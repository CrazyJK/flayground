import type { Metadata } from "next";
import ControlView from "./ControlView";

export const metadata: Metadata = { title: "control" };

export default function Page() {
  return <ControlView />;
}
