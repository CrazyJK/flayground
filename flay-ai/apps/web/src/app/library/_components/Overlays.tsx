"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLibraryEvent } from "../_lib/events";
import { notify, overlayStore, showAlert, type DialogRequest } from "../_lib/notify";
import styles from "./Overlays.module.css";

/** 대화상자 하나 — 좌우 화살표로 버튼을 옮기고 Enter 로 고른다. Esc 는 고르지 않고 닫는다 */
function Dialog({ title, message, buttons, resolve }: DialogRequest) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    dialog?.querySelector<HTMLButtonElement>("[data-primary]")?.focus();
  }, []);

  const moveFocus = (e: React.KeyboardEvent) => {
    // 뒤에 있는 화면의 단축키가 함께 눌리지 않게 한다
    e.stopPropagation();
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const all = Array.from(ref.current?.querySelectorAll("button") ?? []);
    if (step === 0 || all.length === 0) return;
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + step + all.length) % all.length].focus();
  };

  return (
    <dialog
      ref={ref}
      data-nowheel
      className={styles.dialog}
      onKeyDown={moveFocus}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (buttons.length > 0) resolve(null);
      }}
    >
      {title && <h2>{title}</h2>}
      {buttons.length === 0 && <span className={styles.spinner} aria-hidden />}
      <p>{message}</p>
      {buttons.length > 0 && (
        <footer>
          {buttons.map((b) => (
            <button
              key={b.value}
              type="button"
              data-primary={b.primary || undefined}
              onClick={() => resolve(b.value)}
            >
              {b.label}
            </button>
          ))}
        </footer>
      )}
    </dialog>
  );
}

/** 알림과 대화상자를 그린다. 서버가 보낸 알림 문구도 여기서 보인다 */
export default function Overlays() {
  const { toasts, dialogs } = useSyncExternalStore(overlayStore.subscribe, overlayStore.get);

  useLibraryEvent((event) => {
    if (event.type !== "MESSAGE") return;
    const { type, message } = event.data;
    if (type === "Notice") notify(message ?? "");
    else if (type !== "Batch" && type !== "CURL") {
      void showAlert(message ?? JSON.stringify(event.data, null, 1));
    }
  });

  return (
    <>
      <div className={styles.toasts} role="status">
        {toasts.map((t) => (
          <div key={t.id} data-warn={t.warn || undefined}>
            {t.text}
          </div>
        ))}
      </div>
      {dialogs.map((d) => (
        <Dialog key={d.id} {...d} />
      ))}
    </>
  );
}
