"use client";

import { useEffect } from "react";
import { connectFlayEvents } from "../_lib/events";

/** Flay 화면이 떠 있는 동안 서버의 실시간 알림을 받는다 */
export default function EventBridge() {
  useEffect(() => connectFlayEvents(), []);
  return null;
}
