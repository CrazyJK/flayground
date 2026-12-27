/** 서버가 보낸 푸시 알림을 보이고, 누르면 라이브러리 화면을 연다. 요청은 가로채지 않는다. */

const ICON = "/favicon.ico";
const TAG = "flayground-notification";
const CLOSE_MS = 5000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** 받은 내용을 읽는다. JSON 이 아니면 글자 그대로 본문으로 쓴다 */
function readPush(data) {
  try {
    return data?.json() ?? {};
  } catch {
    return { body: data.text() };
  }
}

/** 알림을 띄우고 5초 뒤에 닫는다 */
async function show({ title = "Flayground 알림", body = "새로운 알림이 도착했습니다.", data }) {
  await self.registration.showNotification(title, {
    body,
    data,
    icon: ICON,
    badge: ICON,
    tag: TAG,
    vibrate: [200, 100, 200],
  });
  await new Promise((resolve) => setTimeout(resolve, CLOSE_MS));
  const shown = await self.registration.getNotifications({ tag: TAG });
  shown.forEach((notification) => notification.close());
}

/** 열려 있는 라이브러리 창을 앞으로 가져온다. 없으면 새로 연다 */
async function open(url = "/library") {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const client = clients.find(({ url }) => new URL(url).pathname.startsWith("/library"));
  await (client ? client.focus() : self.clients.openWindow(url));
}

self.addEventListener("push", (event) => event.waitUntil(show(readPush(event.data))));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data?.url));
});
