/**
 * CORS 를 허용할 출처인지 판정한다.
 * @param origin 요청의 Origin 헤더(없으면 undefined)
 * @returns Origin 이 없거나, 호스트가 kamoru.jk(하위 도메인 포함)·localhost·127.0.0.1 이면 true
 */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const { hostname } = new URL(origin);
    return hostname === 'kamoru.jk' || hostname.endsWith('.kamoru.jk') || hostname === 'localhost' || hostname === '127.0.0.1';
  } catch {
    return false;
  }
}
