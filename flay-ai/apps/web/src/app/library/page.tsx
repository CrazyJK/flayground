import { redirect } from "next/navigation";

/** 라이브러리 첫 화면은 대시보드 */
export default function LibraryHome() {
  redirect("/library/dashboard");
}
