import type { Metadata } from "next";
import FlayMapView from "./FlayMapView";

export const metadata: Metadata = { title: "flay map" };

export default function Page() {
  return <FlayMapView />;
}
