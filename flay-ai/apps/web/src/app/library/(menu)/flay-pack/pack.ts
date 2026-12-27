/** 크기가 다른 정사각형을 서로 겹치지 않게 채워 놓기 */

/** 채우는 방향 — 왼쪽 아래부터, 왼쪽 위부터, 가운데부터 둥글게 */
export const PACK_STRATEGIES = ["bottomLeft", "topLeft", "circle"] as const;
export type PackStrategy = (typeof PACK_STRATEGIES)[number];

interface Spot {
  x: number;
  y: number;
}
export interface Square extends Spot {
  size: number;
}

/** 맞붙일 자리를 찾을 때 볼 최근 정사각형 수 */
const RECENT = 400;
const PER_RING = 8;

/** 왼쪽 위(또는 아래)부터 채울 때 놓아 볼 자리 — 이미 놓인 것들의 모서리 */
function cornerSpots(placed: Square[], size: number, height: number, upward: boolean): Spot[] {
  const spots = [{ x: 0, y: upward ? height - size : 0 }];
  for (const { x, y, size: side } of placed.slice(-RECENT)) {
    const [right, bottom] = [x + side, y + side];
    spots.push({ x: right, y });
    if (upward) {
      for (const top of [y - size, bottom - size]) spots.push({ x, y: top }, { x: right, y: top });
    } else {
      spots.push({ x, y: bottom }, { x: right, y: bottom });
    }
  }
  return spots;
}

/**
 * 다음 정사각형을 놓을 자리를 찾는다. 빈자리가 없으면 왼쪽 위(원형은 바깥 둘레)를 돌려준다.
 * @param strategy 채우는 방향. `circle` 은 큰 것부터 차례로 불러야 한다
 * @param placed 이미 놓인 것들
 * @param size 놓을 것의 한 변
 * @param width 채울 곳의 너비
 * @param height 채울 곳의 높이
 * @param total 놓을 것의 전체 개수
 */
export function findSpot(
  strategy: PackStrategy,
  placed: Square[],
  size: number,
  width: number,
  height: number,
  total: number
): Spot {
  const free = (spots: Spot[], score: (spot: Spot) => number): Spot | undefined =>
    spots
      .filter(({ x, y }) => x >= 0 && y >= 0 && x + size <= width && y + size <= height)
      .map((spot) => ({ spot, score: score(spot) }))
      .sort((a, b) => a.score - b.score)
      .find(
        ({ spot: { x, y } }) =>
          !placed.some(
            (p) => x < p.x + p.size && x + size > p.x && y < p.y + p.size && y + size > p.y
          )
      )?.spot;

  if (strategy !== "circle") {
    const upward = strategy === "bottomLeft";
    const spots = cornerSpots(placed, size, height, upward);
    return (
      free(spots, ({ x, y }) => (upward ? height - y : y) * 1000 + x) ?? {
        x: 0,
        y: 0,
      }
    );
  }

  const half = size / 2;
  const [centerX, centerY] = [width / 2, height / 2];
  if (placed.length === 0) return { x: centerX - half, y: centerY - half };

  /** 한 점에서 `angle` 방향으로 `distance` 떨어진 곳에 가운데를 맞춘 자리 */
  const around = (x: number, y: number, angle: number, distance: number): Spot => ({
    x: x + Math.cos(angle) * distance - half,
    y: y + Math.sin(angle) * distance - half,
  });
  const order = placed.length - 1;
  const ring = Math.floor(order / PER_RING);
  const radius = placed[0].size / 2 + half + ring * size * 1.1;
  const step = (2 * Math.PI) / Math.min(PER_RING + ring * 2, total - 1);
  // 자기 차례의 동심원 위와, 이미 놓인 것들의 둘레 여덟 방향
  const spots = Array.from({ length: 12 }, (_, i) =>
    around(centerX, centerY, ((order % PER_RING) + i * 0.1) * step, radius + i * half * 0.1)
  );
  for (const p of placed.slice(1)) {
    const side = p.size / 2;
    for (let i = 0; i < 8; i++) {
      spots.push(around(p.x + side, p.y + side, (i * Math.PI) / 4, side + half));
    }
  }
  const found = free(spots, ({ x, y }) => Math.hypot(x + half - centerX, y + half - centerY));
  if (found) return found;
  const outer = around(
    centerX,
    centerY,
    (placed.length * 2 * Math.PI) / total,
    radius + half * 1.5
  );
  return {
    x: Math.max(0, Math.min(outer.x, width - size)),
    y: Math.max(0, Math.min(outer.y, height - size)),
  };
}
