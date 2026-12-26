import { Router } from 'express';

/**
 * 라우터에 등록된 핸들러를 서버 없이 직접 호출한다.
 * @param router 대상 라우터
 * @param method 소문자 HTTP 메서드
 * @param routePath 등록 경로
 * @param req 핸들러가 읽는 요청 값
 * @returns 응답에 담긴 상태 코드와 본문. 핸들러가 던진 예외는 그대로 전달된다
 */
export function callRoute(router: Router, method: string, routePath: string, req: object): { status: number; body: unknown } {
  const layer = (router as any).stack.find((l: any) => l.route?.path === routePath && l.route.methods[method]);
  const result = { status: 200, body: undefined as unknown };
  const res = {
    status(code: number) {
      result.status = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
    sendStatus(code: number) {
      result.status = code;
      return res;
    },
  };
  layer.route.stack[0].handle({ body: {}, query: {}, params: {}, ...req }, res);
  return result;
}
