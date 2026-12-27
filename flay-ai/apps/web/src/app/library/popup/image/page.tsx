import type { Metadata } from "next";
import ImagePopup from "./ImagePopup";

export const metadata: Metadata = { title: "Image" };

/** 사진 한 장을 보는 창 */
export default function Page() {
  return <ImagePopup />;
}
