"use client";

import { useEffect, useEffectEvent, useId, useState } from "react";
import { useWindowPlaces, type WindowPlace } from "./WindowPosition";

/** 연결된 모니터 정보(Window Management API). 모니터 구성이 바뀌면 `screenschange` 를 보낸다 */
interface ScreenDetails extends EventTarget {
  screens: WindowPlace[];
}

/** 모니터 정보를 얻을 수 없을 때 쓰는 배치(왼쪽부터) */
const FALLBACK: WindowPlace[] = [
  { left: -2560, top: 71, width: 2560, height: 1440 },
  { left: 0, top: 0, width: 1080, height: 1920 },
  { left: 1080, top: 60, width: 2560, height: 1440 },
  { left: 3640, top: -520, width: 1440, height: 2560 },
];
const MARGIN = 30;
const FONT = { family: "sans-serif", size: 128, weight: 700 };

/** 실제 모니터 정보를 묻는다. 지원하지 않는 브라우저면 undefined */
const queryScreens = () =>
  (window as { getScreenDetails?: () => Promise<ScreenDetails> }).getScreenDetails?.();

/** 창 이름을 적었을 때의 너비 */
function textWidth(text: string): number {
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = `${FONT.weight} ${FONT.size}px ${FONT.family}`;
  return context.measureText(text).width;
}

/**
 * 모든 모니터와 그 위에 떠 있는 라이브러리 창들을 줄여 그린 그림.
 * 실제 모니터 배치는 브라우저의 허락이 있어야 알 수 있어, 아직 묻지 않았으면 누를 때 묻는다.
 */
export default function ActivityMonitor({ className = "" }: { className?: string }) {
  const places = useWindowPlaces();
  const [details, setDetails] = useState<ScreenDetails | null>(null);
  const [monitors, setMonitors] = useState(FALLBACK);
  const [askable, setAskable] = useState(false);
  const clipId = useId();

  const readScreens = (found: ScreenDetails) =>
    setMonitors(
      found.screens.map(({ left, top, width, height }) => ({ left, top, width, height }))
    );
  const connect = () => {
    setAskable(false);
    queryScreens()
      ?.then((found) => {
        readScreens(found);
        setDetails(found);
      })
      .catch((error) => console.warn("모니터 정보를 얻지 못했습니다", error));
  };
  const connectGranted = useEffectEvent(() => connect());

  useEffect(() => {
    if (!("getScreenDetails" in window)) return;
    let live = true;
    navigator.permissions
      .query({ name: "window-management" as PermissionName })
      .then(({ state }) => {
        if (!live) return;
        if (state === "granted") connectGranted();
        else setAskable(state === "prompt");
      })
      .catch(() => {
        if (live) setAskable(true);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!details) return;
    const onChange = () => readScreens(details);
    details.addEventListener("screenschange", onChange);
    return () => details.removeEventListener("screenschange", onChange);
  }, [details]);

  const left = Math.min(...monitors.map((m) => m.left));
  const top = Math.min(...monitors.map((m) => m.top));
  const right = Math.max(...monitors.map((m) => m.left + m.width));
  const bottom = Math.max(...monitors.map((m) => m.top + m.height));
  const screens = monitors.map((m) => (
    <rect key={`${m.left},${m.top}`} x={m.left} y={m.top} width={m.width} height={m.height} />
  ));

  return (
    <svg
      viewBox={`${left} ${top} ${right - left} ${bottom - top}`}
      className={className}
      style={{ cursor: askable ? "pointer" : undefined }}
      onClick={askable ? connect : undefined}
    >
      {askable && <title>누르면 실제 모니터 배치를 쓰도록 허락을 묻습니다</title>}
      <clipPath id={clipId}>{screens}</clipPath>
      <g fill="var(--border)">{screens}</g>
      <g clipPath={`url(#${clipId})`}>
        {Object.entries(places).map(([name, place]) => {
          const width = Math.max(0, place.width - MARGIN * 2);
          return (
            <g key={name}>
              <rect
                x={place.left + MARGIN}
                y={place.top + MARGIN}
                width={width}
                height={Math.max(0, place.height - MARGIN * 2)}
                fill="var(--primary)"
                stroke="var(--background)"
                strokeWidth={20}
                strokeLinejoin="round"
              />
              <text
                x={place.left + place.width / 2}
                y={place.top + place.height / 2}
                textAnchor="middle"
                fill="var(--primary-foreground)"
                fontFamily={FONT.family}
                fontSize={FONT.size}
                fontWeight={FONT.weight}
                textLength={textWidth(name) > width ? width : undefined}
                lengthAdjust="spacingAndGlyphs"
              >
                {name}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}
