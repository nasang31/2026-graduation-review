import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { currentRound, one } from './db';

const SECRET = process.env.JWT_SECRET || 'dev-only-secret-change-me';

export type Role = 'student' | 'judge' | 'admin';

export type Principal = {
  role: Role;
  id: number;          // student.id / judge.id / 0 for admin
  name: string;
  round?: number;      // 심사위원 토큰 발급 시점의 차수
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: Principal;
    }
  }
}

export const hash = (plain: string) => bcrypt.hash(plain, 10);
export const verify = (plain: string, digest: string) => bcrypt.compare(plain, digest);

/**
 * 심사위원 토큰은 길게 잡는다. 태블릿이 로그인 상태를 유지해야 하고
 * 심사 당일 지하에서 만료되면 복구할 방법이 없다. 차수 전환 시에만 끊는다.
 */
export function sign(p: Principal): string {
  const ttl = p.role === 'judge' ? '30d' : '12h';
  return jwt.sign(p, SECRET, { expiresIn: ttl });
}

export function auth(...allowed: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      return res.status(401).json({ error: '로그인이 필요합니다.' });
    }
    try {
      const p = jwt.verify(header.slice(7), SECRET) as Principal;
      if (allowed.length && !allowed.includes(p.role)) {
        return res.status(403).json({ error: '권한이 없습니다.' });
      }
      req.user = p;
      next();
    } catch {
      return res.status(401).json({ error: '세션이 만료되었습니다. 다시 로그인해 주세요.' });
    }
  };
}

/**
 * 차수 전환 시 심사위원 세션을 무효화한다 (v5 §8-2, §10).
 *
 * 중요 — 401을 주더라도 클라이언트는 기기에 쌓인 미전송 점수를 지우지 않는다.
 * 재로그인 후 그대로 올린다. 응답에 keepLocalData 플래그를 실어
 * 클라이언트가 '세션 만료'와 '데이터 폐기'를 혼동하지 않게 한다.
 */
export async function requireCurrentRound(req: Request, res: Response, next: NextFunction) {
  const p = req.user!;
  if (p.role !== 'judge') return next();

  const now = await currentRound();
  if (p.round !== now) {
    return res.status(401).json({
      error: `심사 차수가 ${now}차로 전환되었습니다. 다시 로그인해 주세요.`,
      code: 'ROUND_CHANGED',
      currentRound: now,
      keepLocalData: true,
    });
  }

  const belongs = await one(
    'SELECT 1 FROM judge_round WHERE judge_id = $1 AND round = $2',
    [p.id, now]
  );
  if (!belongs) {
    return res.status(403).json({ error: `${now}차 심사 참여자로 등록되어 있지 않습니다.` });
  }
  next();
}

/** 관리자는 단일 계정이다 (v5 §3). 환경변수의 해시와 대조한다. */
export async function checkAdmin(password: string): Promise<boolean> {
  const digest = process.env.ADMIN_PW_HASH;
  if (!digest) throw new Error('ADMIN_PW_HASH가 설정되지 않았습니다.');
  return verify(password, digest);
}
