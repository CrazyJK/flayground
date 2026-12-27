/** 그림에서 많이 쓰인 색 뽑기 */

export type Rgb = [number, number, number];

const SCALE = 0.2;
const STEP = 16;
const MIN_SATURATION = 0.15;
const MIN_LIGHTNESS = 0.05;
const MAX_LIGHTNESS = 0.95;

/**
 * 많이 쓰인 색을 앞에서부터 뽑는다. 비슷한 색은 묶고, 회색·아주 밝거나 어두운 색은 뺀다.
 * @param image 다 불러온 그림(다른 서버의 그림이면 `crossOrigin` 이 있어야 한다)
 * @param limit 뽑을 개수
 */
export function dominantColors(image: HTMLImageElement, limit = 5): Rgb[] {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * SCALE));
  canvas.height = Math.max(1, Math.round(image.height * SCALE));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);

  const counts = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]].map((v) => Math.floor(v / STEP) * STEP);
    const key = (r << 16) | (g << 8) | b;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const scored: { rgb: Rgb; score: number }[] = [];
  for (const [key, count] of counts) {
    const rgb: Rgb = [key >> 16, (key >> 8) & 255, key & 255];
    const [max, min] = [Math.max(...rgb) / 255, Math.min(...rgb) / 255];
    const lightness = (max + min) / 2;
    if (max === min || lightness < MIN_LIGHTNESS || lightness > MAX_LIGHTNESS) continue;
    const saturation = (max - min) / (lightness > 0.5 ? 2 - max - min : max + min);
    if (saturation < MIN_SATURATION) continue;
    scored.push({ rgb, score: Math.log(count + 1) * lightness });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ rgb }) => rgb);
}
