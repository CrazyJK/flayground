/** 대시보드 차트의 자료와 옵션 */
import { BarChart, PieChart, TreemapChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import * as echarts from "echarts/core";
import type { ChartOption } from "../../_components/EChart";
import type { Flay } from "../../_lib/types";

echarts.use([PieChart, BarChart, TreemapChart, GridComponent]);

export interface Slice {
  name: string;
  value: number;
}

/** 이 개수를 넘는 달은 막대를 눈에 띄는 색으로 칠하고 높이는 여기서 자른다 */
const MONTH_LIMIT = 100;
/** 랭크 0~5 를 옅은 색에서 진한 색으로 */
const RANK_SHADES = [0.12, 0.28, 0.44, 0.6, 0.85, 1];

/** 랭크 0~5 의 작품 수 */
export const countRanks = (list: Flay[]): Slice[] =>
  RANK_SHADES.map((_, rank) => ({
    name: String(rank),
    value: list.filter((flay) => flay.video.rank === rank).length,
  }));

/**
 * 많이 나온 이름을 앞에서부터 20개까지 고른다. 전체의 2% 가 안 되는 이름은 빼되, 모두 안 되면 그대로 20개.
 * @param names 나온 이름을 모두 늘어놓은 것
 */
export function topNames(names: string[]): Slice[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const sorted = [...counts].map(([name, value]) => ({ name, value }));
  sorted.sort((a, b) => b.value - a.value);
  const major = sorted.filter(({ value }) => value / names.length >= 0.02);
  return (major.length > 0 ? major : sorted).slice(0, 20);
}

/** 작품에 나온 배우 이름을 모두 늘어놓는다(이름을 모르는 배우는 뺀다) */
export const actressNames = (list: Flay[]): string[] =>
  list.flatMap((flay) => flay.actressList).filter((name) => name && name !== "Amateur");

/**
 * 첫 달부터 마지막 달까지 달마다 나온 작품 수
 * @returns `name` 은 `yyyy.MM`. 작품이 없는 달도 0 으로 들어 있다
 */
export function countMonths(list: Flay[]): Slice[] {
  const counts = new Map<number, number>();
  for (const { release } of list) {
    const [, year, month] = /^(\d{4})\.(\d{2})/.exec(release) ?? [];
    if (!year) continue;
    const index = Number(year) * 12 + Number(month) - 1;
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const first = Math.min(...counts.keys());
  const last = Math.max(...counts.keys());
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const index = first + i;
    const month = String((index % 12) + 1).padStart(2, "0");
    return { name: `${Math.floor(index / 12)}.${month}`, value: counts.get(index) ?? 0 };
  });
}

/** 랭크 분포 원그래프 */
export const rankPie =
  (slices: Slice[]): ChartOption =>
  ({ color, fontSize, tooltip }) => ({
    tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)", ...tooltip },
    series: [
      {
        type: "pie",
        radius: ["15%", "80%"],
        center: ["50%", "50%"],
        data: slices.map((slice, rank) => ({
          ...slice,
          itemStyle: { color: color("--primary", RANK_SHADES[rank], "--card") },
          label: {
            show: slice.value > 0,
            color: color(rank < 4 ? "--foreground" : "--primary-foreground"),
          },
        })),
        itemStyle: { borderWidth: 1, borderColor: color("--card") },
        label: { position: "inside", formatter: "{b}\n{c}", fontSize },
        labelLine: { show: false },
      },
    ],
  });

/** 이름별 비중 트리맵. 크기와 글자로 견주므로 색은 하나만 쓴다 */
export const nameTreemap = (slices: Slice[]): ChartOption => {
  const total = slices.reduce((sum, { value }) => sum + value, 0);
  return ({ color, fontSize, tooltip }) => {
    const itemStyle = { borderWidth: 1, borderColor: color("--card"), gapWidth: 1 };
    return {
      color: [color("--primary")],
      tooltip: {
        trigger: "item",
        formatter: ({ name, value }: Slice) =>
          `${echarts.format.encodeHTML(name)}: ${value.toLocaleString()} (${((value / total) * 100).toFixed(1)}%)`,
        ...tooltip,
      },
      series: [
        {
          type: "treemap",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          data: slices,
          label: {
            show: true,
            formatter: "{b}\n{c}",
            fontSize,
            color: color("--primary-foreground"),
          },
          itemStyle,
          levels: [{ itemStyle }],
        },
      ],
    };
  };
};

/** 월별 발매 수 막대그래프 */
export const monthBars =
  (months: Slice[]): ChartOption =>
  ({ color, fontSize, tooltip }) => ({
    tooltip: {
      trigger: "axis",
      formatter: ([{ name, value }]: Slice[]) => `${name}: ${value}건`,
      ...tooltip,
    },
    grid: { left: 5, right: 5, top: 10, bottom: 10 },
    xAxis: {
      type: "category",
      data: months.map(({ name }) => name),
      axisLabel: {
        fontSize,
        color: color("--foreground"),
        interval: (index: number) => months[index].name.endsWith(".01"),
        formatter: (name: string) => name.slice(0, 4),
      },
      axisTick: { show: false },
      axisLine: { show: false },
    },
    yAxis: { type: "value", max: MONTH_LIMIT, show: false },
    series: [
      {
        type: "bar",
        barMaxWidth: 4,
        itemStyle: { color: color("--primary") },
        data: months.map(({ value }) =>
          value > MONTH_LIMIT ? { value, itemStyle: { color: color("--destructive") } } : value
        ),
      },
    ],
  });
