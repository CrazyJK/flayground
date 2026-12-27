/** 작품 지도의 자료와 차트 옵션 */
import { packEnclose, packSiblings } from "d3-hierarchy";
import { GraphChart } from "echarts/charts";
import * as echarts from "echarts/core";
import { LabelLayout } from "echarts/features";
import type { ChartOption } from "../../_components/EChart";
import { coverUrl } from "../../_lib/client";
import type { Flay } from "../../_lib/types";

echarts.use([GraphChart, LabelLayout]);

export type MapTab = "studio" | "actress" | "tag" | "flay";

/** 원 하나 */
export interface Bubble {
  name: string;
  /** 원의 넓이를 정하는 값 */
  value: number;
  flays: Flay[];
  /** 누르면 열 태그 */
  tagId?: number;
}

const COVER_PX = 200;
/** 툴팁에 적는 작품 수 */
const TOOLTIP_FLAYS = 20;

const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length)}…` : text;
const html = (text: string) => echarts.format.encodeHTML(text);

/**
 * 작품을 이름별로 묶어 많은 순으로 늘어놓는다.
 * @param namesOf 작품에서 이름(과 태그 번호)을 꺼내는 함수
 */
function groupFlays(
  list: Flay[],
  namesOf: (flay: Flay) => { name: string; tagId?: number }[]
): Bubble[] {
  const groups = new Map<string | number, Bubble>();
  for (const flay of list) {
    for (const { name, tagId } of namesOf(flay)) {
      const key = tagId ?? name;
      const group = groups.get(key) ?? { name, value: 0, flays: [], tagId };
      group.flays.push(flay);
      group.value += 1;
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort((a, b) => b.value - a.value);
}

/**
 * 탭마다 보일 원을 만든다.
 * @param all 모든 작품
 * @param byScore 점수가 높은 순으로 늘어놓은 작품
 */
export function buildBubbles(all: Flay[], byScore: Flay[]): Record<MapTab, Bubble[]> {
  return {
    studio: groupFlays(all, ({ studio }) => [{ name: studio }]),
    actress: groupFlays(all, ({ actressList }) =>
      actressList.filter((name) => name && name !== "Amateur").map((name) => ({ name }))
    ),
    tag: groupFlays(all, ({ video }) => video.tags.map(({ id, name }) => ({ name, tagId: id }))),
    flay: byScore
      .filter(({ score }) => score > 0)
      .slice(0, 100)
      .map((flay) => ({
        name: `${flay.opus} ${cut(flay.title, 8)}`,
        value: flay.score ** 3,
        flays: [flay],
      })),
  };
}

/** 커버의 가운데를 동그랗게 오려 data URL 로 만든다. 불러오지 못하면 null */
export async function circleCover(opus: string): Promise<string | null> {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = coverUrl(opus);
  try {
    await image.decode();
  } catch {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = COVER_PX;
  const context = canvas.getContext("2d")!;
  context.arc(COVER_PX / 2, COVER_PX / 2, COVER_PX / 2, 0, Math.PI * 2);
  context.clip();
  const side = Math.min(image.width, image.height);
  const [x, y] = [(image.width - side) / 2, (image.height - side) / 2];
  context.drawImage(image, x, y, side, side, 0, 0, COVER_PX, COVER_PX);
  return canvas.toDataURL("image/png");
}

/** 작품 하나의 툴팁 — 커버 위에 품번·제목과 제작사·배우·발매일 */
const flayTooltip = ({ opus, title, studio, actressList, release }: Flay) => `
  <div style="position:relative;width:400px;height:269px;overflow:hidden;border-radius:12px;white-space:normal">
    <img src="${coverUrl(opus)}" alt="" style="width:100%;height:100%;object-fit:cover">
    <div style="position:absolute;inset:auto 0 0;padding:8px;background:var(--flay-overlay);line-height:1.4;word-break:break-all">
      <div style="font-weight:600;font-size:14px">${html(`${opus} ${title}`)}</div>
      <div style="font-size:12px">${html(`${studio} · ${actressList.join(", ")} · ${release}`)}</div>
    </div>
  </div>`;

/** 묶음의 툴팁 — 작품 수와 두 줄로 늘어놓은 작품 20편 */
function groupTooltip({ name, value, flays }: Bubble): string {
  const cells = flays
    .slice(0, TOOLTIP_FLAYS)
    .map(({ opus, title }) => `<span>${html(`${opus} ${cut(title, 10)}`)}</span>`);
  const rest = flays.length - TOOLTIP_FLAYS;
  return `
    <div style="padding:8px">
      <b>${html(name)}: ${value}</b>
      <div style="display:grid;grid-template-columns:auto auto;gap:0 1em;margin-top:4px;font-family:var(--font-mono)">${cells.join("")}</div>
      ${rest > 0 ? `<div>...외 ${rest}개</div>` : ""}
    </div>`;
}

/** 값들이 놓인 범위의 시작과 길이. 한 점뿐이면 양옆으로 1 씩 넓힌다 */
function extent(values: number[]): [start: number, length: number] {
  if (values.length === 0) return [0, 1];
  const [min, max] = [Math.min(...values), Math.max(...values)];
  return min === max ? [min - 1, 2] : [min, max - min];
}

/**
 * 값이 클수록 큰 원을 빈틈없이 모아 화면 가운데에 놓는다.
 * @param covers 품번 → 동그란 커버. 있으면 원 대신 커버를 그린다
 * @param size 차트의 크기(px)
 */
export function bubbleOption(
  bubbles: Bubble[],
  covers: Map<string, string> | null,
  size: { width: number; height: number }
): ChartOption {
  const max = Math.max(...bubbles.map(({ value }) => value), 1);
  const circles = packSiblings(
    // 원 사이에 틈이 생기게 반지름을 3 만큼 크게 잡아 모은다
    bubbles.map((bubble) => ({ bubble, r: 13 + Math.sqrt(bubble.value / max) * 80 }))
  );
  // 원이 없으면 packEnclose 가 undefined 를 돌려준다
  const radius = packEnclose(circles)?.r ?? 1;
  const scale = (Math.min(size.width, size.height) / (radius * 2)) * 0.92;
  const placed = circles.map(({ bubble, r, x, y }) => ({
    bubble,
    x: size.width / 2 + x * scale,
    y: size.height / 2 + y * scale,
    symbolSize: (r - 3) * 2 * scale,
  }));
  const [left, width] = extent(placed.map(({ x }) => x));
  const [top, height] = extent(placed.map(({ y }) => y));

  return ({ color, tooltip }) => ({
    tooltip: {
      trigger: "item",
      ...tooltip,
      padding: 0,
      formatter: ({ data }: { data: { bubble: Bubble } }) =>
        covers ? flayTooltip(data.bubble.flays[0]) : groupTooltip(data.bubble),
    },
    animationDuration: 800,
    animationEasingUpdate: "quinticInOut",
    stateAnimation: { duration: 300, easing: "cubicOut" },
    series: [
      {
        type: "graph",
        layout: "none",
        roam: true,
        // 놓은 자리를 차트가 다시 늘이거나 줄이지 않게 그 범위를 그대로 준다
        left,
        top,
        width,
        height,
        data: placed.map(({ bubble, ...place }, i) => {
          const cover = covers?.get(bubble.flays[0].opus);
          return {
            ...place,
            bubble,
            id: String(i),
            name: bubble.name,
            value: bubble.value,
            symbol: cover ? `image://${cover}` : "circle",
          };
        }),
        links: [],
        itemStyle: {
          color: color("--muted-foreground", 0.3),
          borderColor: color("--border"),
          borderWidth: 1,
        },
        label: {
          show: true,
          position: "inside",
          formatter: ({ data }: { data: { bubble: Bubble } }) =>
            covers ? data.bubble.flays[0].opus : `${data.bubble.name}\n${data.bubble.value}`,
          fontSize: 10,
          color: color("--foreground"),
          // 커버 위에서도 읽히게 바탕을 깐다
          ...(covers && {
            backgroundColor: color("--background"),
            padding: [1, 3],
            borderRadius: 3,
          }),
        },
        emphasis: { focus: "self", blurScope: "global", label: { fontSize: 13, fontWeight: 600 } },
        blur: { itemStyle: { opacity: 0.15 }, label: { opacity: 0.15 } },
        labelLayout: { hideOverlap: true },
      },
    ],
  });
}
