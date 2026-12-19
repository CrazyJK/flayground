import type { Metadata } from "next";
import Gallery from "../edit/Gallery";

export const metadata: Metadata = { title: "갤러리" };

/**
 * 갤러리 창(팝업 전용 — 헤더·네비게이션 링크 없음). 지시 편집·사진 합성의 "갤러리" 버튼이 같은 이름의 창 하나로 연다.
 * @returns 창 전체를 채우는 갤러리
 */
export default function GalleryPage() {
  return <Gallery />;
}
