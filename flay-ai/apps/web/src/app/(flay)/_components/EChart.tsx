"use client";

import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([TooltipComponent, CanvasRenderer]);

/** 차트에 넘길 지금 테마의 색과 글자 크기 */
export interface ChartTheme {
  /**
   * 토큰의 색을 `rgb()` 로 돌려준다(차트는 CSS 변수를 읽지 못한다).
   * @param token `--primary` 같은 토큰 이름
   * @param alpha 얼마나 진하게 칠할지(0~1)
   * @param under 옅게 칠할 때 밑에 깔 토큰
   */
  color: (token: string, alpha?: number, under?: string) => string;
  /** 차트가 놓인 자리의 글자 크기(px) */
  fontSize: number;
  /** 툴팁 공통 모양 */
  tooltip: Record<string, unknown>;
}

/** 지금 테마로 차트 옵션을 만드는 함수 */
export type ChartOption = (theme: ChartTheme) => echarts.EChartsCoreOption;

/** 차트가 놓인 자리에서 테마 값을 읽는다 */
function readTheme(element: HTMLElement): ChartTheme {
  const style = getComputedStyle(element);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const paint = (token: string, alpha: number) => {
    context.globalAlpha = alpha;
    context.fillStyle = style.getPropertyValue(token).trim();
    context.fillRect(0, 0, 1, 1);
  };
  const color: ChartTheme["color"] = (token, alpha = 1, under = "--background") => {
    paint(under, 1);
    paint(token, alpha);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return `rgb(${r}, ${g}, ${b})`;
  };
  const fontSize = parseFloat(style.fontSize);
  return {
    color,
    fontSize,
    tooltip: {
      backgroundColor: color("--popover"),
      borderColor: color("--border"),
      textStyle: { color: color("--popover-foreground"), fontSize },
      extraCssText: "border-radius: 12px; box-shadow: none;",
    },
  };
}

/** `<html>` 의 테마 표시가 바뀌는 것을 지켜본다 */
function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

/**
 * ECharts 차트. 크기가 바뀌면 맞춰 그리고, 테마가 바뀌면 옵션을 다시 만들어 그린다.
 * 쓰는 화면이 차트 종류를 `echarts.use()` 로 등록해 둔다.
 * @param option 옵션을 만드는 함수. 바뀔 때마다 새로 그리므로 `useMemo` 로 붙잡아 둔다
 * @param onClick 항목을 눌렀을 때
 * @param className 크기를 정하는 클래스
 */
export default function EChart({
  option,
  onClick,
  className,
}: {
  option: ChartOption;
  onClick?: (event: echarts.ECElementEvent) => void;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts>(null);
  const dark = useSyncExternalStore(subscribeTheme, isDark);
  const handleClick = useEffectEvent((event: echarts.ECElementEvent) => onClick?.(event));

  useEffect(() => {
    const element = box.current!;
    const created = echarts.init(element);
    chart.current = created;
    created.on("click", (event) => handleClick(event));
    const observer = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = element;
      // 처음 나타나는 움직임이 끊기지 않게 크기가 정말 바뀌었을 때만 다시 맞춘다
      if (clientWidth !== created.getWidth() || clientHeight !== created.getHeight()) {
        created.resize();
      }
    });
    observer.observe(element);
    // 캔버스에 그린 글자는 글꼴이 늦게 도착해도 저절로 바뀌지 않아 다시 그린다
    const redraw = () => created.resize();
    document.fonts.addEventListener("loadingdone", redraw);
    return () => {
      document.fonts.removeEventListener("loadingdone", redraw);
      observer.disconnect();
      created.dispose();
    };
  }, []);

  useEffect(() => {
    const element = box.current!;
    const { fontFamily } = getComputedStyle(element);
    chart.current!.setOption(
      { textStyle: { fontFamily }, ...option(readTheme(element)) },
      { notMerge: true }
    );
  }, [option, dark]);

  return <div ref={box} className={className} />;
}
