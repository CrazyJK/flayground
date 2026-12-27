"use client";

import { useEffect } from "react";
import { connectLibraryEvents } from "../_lib/events";

/** 라이브러리 화면이 떠 있는 동안 서버의 실시간 알림을 받는다 */
export default function EventBridge() {
  useEffect(() => connectLibraryEvents(), []);
  return null;
}
