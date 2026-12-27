"use client";

import ActivityMonitor from "../../_components/ActivityMonitor";
import { clearWindowPlaces } from "../../_components/WindowPosition";

/** 떠 있는 창들의 자리를 모니터 그림으로 보는 창 */
export default function MonitorPopup() {
  return (
    <main className="fixed inset-0 p-8">
      <ActivityMonitor className="size-full" />
      <button type="button" className="fixed top-0 right-0 p-2" onClick={clearWindowPlaces}>
        Clear
      </button>
    </main>
  );
}
