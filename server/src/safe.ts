import { Router, Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * 비동기 라우트의 오류를 반드시 잡아 넘긴다.
 *
 * Express 4는 async 함수가 던진 오류를 스스로 받아내지 못한다.
 * 라우트 하나에서 처리되지 않은 오류가 나면 Node가 프로세스를 끝낸다.
 * 관리자가 잘못된 값을 한 번 넣었다는 이유로 심사위원 전원의 서버가 멈춘다.
 * 실제로 그렇게 죽는 것을 확인했고, 심사 당일이었다면 되돌릴 방법이 없었다.
 *
 * 라우트마다 try/catch를 적어 두면 언젠가 빠뜨린다.
 * 사람이 기억해야 하는 안전장치는 안전장치가 아니다.
 * 라우터 자체를 바꿔 모든 경로가 자동으로 보호받게 한다.
 */
function wrap(fn: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    try {
      const out: unknown = (fn as (...a: any[]) => unknown)(req, res, next);
      if (out && typeof (out as Promise<unknown>).catch === 'function') {
        (out as Promise<unknown>).catch(next);
      }
    } catch (e) {
      next(e);
    }
  };
}

/** 이 라우터로 등록한 모든 경로는 오류가 새어 나가지 않는다. */
export function safeRouter(): Router {
  const r = Router();
  for (const m of ['get', 'post', 'put', 'patch', 'delete', 'use'] as const) {
    const original = (r as any)[m].bind(r);
    (r as any)[m] = (...args: any[]) =>
      original(...args.map((a) => (typeof a === 'function' ? wrap(a) : a)));
  }
  return r;
}
