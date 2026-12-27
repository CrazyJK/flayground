/** 화면 어디서나 부르는 알림·대화상자. 그리는 일은 `_components/Overlays.tsx` 가 한다. */

export interface Toast {
  id: number;
  text: string;
  warn: boolean;
}

export interface DialogButton {
  label: string;
  value: string;
  primary?: boolean;
}

export interface DialogRequest {
  id: number;
  title: string;
  message: string;
  buttons: DialogButton[];
  /** 고른 버튼의 값. 그냥 닫으면 null. 버튼이 없는 대화상자는 `close` 로만 닫힌다 */
  resolve: (value: string | null) => void;
}

interface OverlayState {
  toasts: Toast[];
  dialogs: DialogRequest[];
}

let state: OverlayState = { toasts: [], dialogs: [] };
let nextId = 0;
const listeners = new Set<() => void>();

function update(next: Partial<OverlayState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

/** `useSyncExternalStore` 용 저장소 */
export const overlayStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get: () => state,
};

/**
 * 오른쪽 아래에 잠깐 나왔다 사라지는 알림
 * @param text 보일 문구
 * @param warn 실패·주의 알림인지
 * @param ms 보이는 시간
 */
export function notify(text: string, warn = false, ms = 3000): void {
  const id = ++nextId;
  update({ toasts: [...state.toasts, { id, text, warn }] });
  setTimeout(() => update({ toasts: state.toasts.filter((t) => t.id !== id) }), ms);
}

/** 대화상자를 열고, 닫는 함수와 고른 값을 돌려준다 */
function open(title: string, message: string, buttons: DialogButton[]) {
  const id = ++nextId;
  let close: (value: string | null) => void = () => {};
  const result = new Promise<string | null>((resolve) => {
    close = (value) => {
      update({ dialogs: state.dialogs.filter((d) => d.id !== id) });
      resolve(value);
    };
  });
  update({ dialogs: [...state.dialogs, { id, title, message, buttons, resolve: close }] });
  return { result, close };
}

/**
 * 버튼을 직접 정하는 대화상자
 * @returns 고른 버튼의 값. 그냥 닫으면 null
 */
export const showDialog = (
  message: string,
  buttons: DialogButton[],
  title = "알림"
): Promise<string | null> => open(title, message, buttons).result;

/** 확인 버튼만 있는 대화상자. 닫히면 끝난다 */
export async function showAlert(message: string, title = "알림"): Promise<void> {
  await open(title, message, [{ label: "확인", value: "ok", primary: true }]).result;
}

/**
 * 확인·취소 대화상자
 * @returns 확인을 골랐는지
 */
export async function showConfirm(message: string, title = "확인", ok = "확인"): Promise<boolean> {
  const buttons = [
    { label: "취소", value: "cancel" },
    { label: ok, value: "ok", primary: true },
  ];
  return (await open(title, message, buttons).result) === "ok";
}

/**
 * 끝날 때까지 닫을 수 없는 진행 표시
 * @returns 닫는 함수
 */
export function showLoading(message = "처리 중입니다"): () => void {
  const { close } = open("", message, []);
  return () => close(null);
}
