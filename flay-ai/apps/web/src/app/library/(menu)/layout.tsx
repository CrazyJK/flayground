import SideNav from "../_components/SideNav";

/** 왼쪽 메뉴가 있는 라이브러리 화면 */
export default function MenuLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SideNav />
      {children}
    </>
  );
}
