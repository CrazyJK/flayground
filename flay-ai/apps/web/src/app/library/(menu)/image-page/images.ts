/** 사진 화면들이 함께 쓰는 함수 */
import { imageUrl } from "../../_lib/client";
import { dominantColors } from "../../_lib/dominantColors";

/**
 * 사진 창을 연다.
 * @param idx 사진 번호
 * @param features `window.open` 의 창 설정
 */
export function openImagePopup(idx: number, features: string): void {
  window.open(`/library/popup/image#${idx}`, `image${idx}`, features);
}

/** 지금 창 가운데에 작은 사진 창을 연다. 사진을 받으면 창이 스스로 커진다 */
export function openSmallImagePopup(idx: number): void {
  const size = 100;
  const left = window.screenX + window.innerWidth / 2 - size / 2;
  const top = window.screenY + window.innerHeight / 2 - size / 2;
  openImagePopup(idx, `top=${top},left=${left},width=${size}px,height=${size}px`);
}

/**
 * 사진을 미리 받는다.
 * @param idx 사진 번호
 * @param cors 색을 뽑을 그림인지
 * @returns 다 읽은 그림. 읽지 못하면 거부한다
 */
export async function preloadImage(idx: number, cors = false): Promise<HTMLImageElement> {
  const image = new Image();
  if (cors) image.crossOrigin = "anonymous";
  image.src = imageUrl(idx);
  await image.decode();
  return image;
}

/** 사진의 대표색. 뽑을 색이 없으면 옅은 빨강 */
export function accentColor(image: HTMLImageElement): string {
  const [color] = dominantColors(image, 1);
  return color ? `rgb(${color.join(",")})` : "rgba(255,0,0,0.25)";
}
