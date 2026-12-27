"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import { request } from "../_lib/client";
import { notify, showAlert } from "../_lib/notify";
import ActivityMonitor from "./ActivityMonitor";
import { MENU } from "./menu";
import styles from "./SideNavTools.module.css";

const SideNavFacade = dynamic(() => import("./SideNavFacade"), { ssr: false });
const SideNavMemo = dynamic(() => import("./SideNavMemo"), { ssr: false });

/** 메뉴 아래쪽 도구 — 떠 있는 창 그림, 푸시 알림, 원형 영상, 작은 창, 메모 */
export default function SideNavTools() {
  const pathname = usePathname();
  return (
    <div className={styles.tools}>
      <button
        type="button"
        aria-label="떠 있는 창 보기"
        className={styles.monitor}
        onClick={() => window.open("/popup/monitor", "popup.monitor", "width=1200,height=410")}
      >
        <ActivityMonitor />
      </button>
      <PushToggle />
      {/* 화면을 옮기면 띄워 둔 영상과 메모를 닫는다 */}
      <FloatingTools key={pathname} pathname={pathname} />
    </div>
  );
}

/** 화면 위에 띄우는 도구들 */
function FloatingTools({ pathname }: { pathname: string }) {
  const [facade, setFacade] = useState(false);
  const [memo, setMemo] = useState(false);
  // 메모 창의 자리는 메뉴 이름별로 기억한다
  const label = menuLabel(pathname);
  return (
    <>
      <button type="button" onClick={() => setFacade(true)}>
        Facade
      </button>
      <button type="button" onClick={() => void openPip()}>
        PIP
      </button>
      <button type="button" aria-pressed={memo} onClick={() => setMemo(!memo)}>
        Memo
      </button>
      {(facade || memo) &&
        createPortal(
          // 띄운 것을 누른 일이 메뉴로 전해져 메뉴가 고정되지 않게 한다
          <div className="contents" onClick={(e) => e.stopPropagation()}>
            {facade && <SideNavFacade onEnd={() => setFacade(false)} />}
            {memo && (
              <SideNavMemo
                storageKey={`modalWindow-memo-editor-${label.replace(/\s+/g, "")}`}
                onClose={() => setMemo(false)}
              />
            )}
          </div>,
          // 처음 그릴 때는 아직 문서에 없으므로 띄울 때만 찾는다
          document.querySelector(".flay")!
        )}
    </>
  );
}

/** 주소에 맞는 메뉴 이름. 메뉴에 없는 화면이면 빈 문자열 */
const menuLabel = (pathname: string): string =>
  MENU.find((item) => item?.href === pathname)?.label ?? "";

/** 늘 위에 떠 있는 작은 창을 연다. 색과 글꼴은 이 창과 같다 */
async function openPip() {
  const { documentPictureInPicture } = window as {
    documentPictureInPicture?: {
      requestWindow: (size: { width: number; height: number }) => Promise<Window>;
    };
  };
  if (!documentPictureInPicture) return notify("이 브라우저는 PIP 창을 지원하지 않습니다", true);
  try {
    const { document: pip } = await documentPictureInPicture.requestWindow({
      width: 300,
      height: 400,
    });
    pip.documentElement.className = document.documentElement.className;
    pip.documentElement.style.colorScheme = document.documentElement.style.colorScheme;
    document
      .querySelectorAll<HTMLLinkElement | HTMLStyleElement>('link[rel="stylesheet"], style')
      .forEach((source) => {
        const copy = source.cloneNode(true) as typeof source;
        if ("href" in copy && "href" in source) copy.href = source.href;
        pip.head.append(copy);
      });
    pip.body.className = "bg-background p-2 text-xl text-foreground";
    pip.body.textContent = "PIP Content";
  } catch (error) {
    console.error(error);
    notify("PIP 창을 열지 못했습니다", true);
  }
}

/** 지금 구독. 서비스 워커를 등록한 적이 없거나 지원하지 않으면 null */
async function getSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker?.getRegistration();
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

/** 이 브라우저를 구독하고 서버에 알린다. 서버가 받지 않으면 구독을 되돌린다 */
async function subscribePush(): Promise<void> {
  const key = await (await request("/push/vapid-public-key")).text();
  await navigator.serviceWorker.register("/service-worker.js");
  const { pushManager } = await navigator.serviceWorker.ready;
  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key.trim(),
  });
  try {
    await request("/push/subscriptions", "POST", subscription.toJSON());
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
}

/** 브라우저가 닫혀 있어도 서버 알림을 받을지 켜고 끄는 단추 */
function PushToggle() {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getSubscription()
      .then((subscription) => {
        if (live) setOn(subscription !== null);
      })
      .catch(console.error);
    return () => {
      live = false;
    };
  }, []);

  const toggle = async () => {
    setBusy(true);
    try {
      const subscription = await getSubscription();
      if (subscription) {
        await request("/push/subscriptions", "DELETE", subscription.toJSON());
        await subscription.unsubscribe();
      } else if (!("serviceWorker" in navigator && "PushManager" in window)) {
        throw new Error("이 브라우저는 푸시 알림을 지원하지 않습니다");
      } else if ((await Notification.requestPermission()) !== "granted") {
        throw new Error("알림 권한이 거부되었습니다");
      } else {
        await subscribePush();
      }
      setOn(!subscription);
    } catch (error) {
      console.error(error);
      void showAlert(
        `알림 설정을 바꾸지 못했습니다.\n${error instanceof Error ? error.message : error}`,
        "오류"
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <input
        type="checkbox"
        id="side-nav-push"
        checked={on}
        disabled={busy}
        onChange={() => void toggle()}
      />
      <label htmlFor="side-nav-push">Push</label>
    </div>
  );
}
