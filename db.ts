import { Pool, PoolClient, types } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

/**
 * pg는 BIGINT(OID 20)를 기본적으로 문자열로 돌려준다.
 * 자바스크립트 number가 모든 bigint를 담지 못하기 때문인데,
 * 이 시스템의 ID는 최대 수천 단위라 안전 범위 안이다.
 * 문자열로 두면 토큰의 id와 DB의 id를 === 로 비교할 때 조용히 어긋난다.
 * 여기서 한 번 숫자로 못 박는다.
 */
types.setTypeParser(types.builtins.INT8, (v) => parseInt(v, 10));
/** NUMERIC(가중치·평균)도 마찬가지. 계산에 바로 쓴다. */
types.setTypeParser(types.builtins.NUMERIC, (v) => parseFloat(v));

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'disable' ? undefined : { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30_000,
});

pool.on('error', (err) => {
  console.error('[db] idle client error', err);
});

export async function query<T = any>(text: string, params: any[] = []): Promise<T[]> {
  const res = await pool.query(text, params);
  return res.rows as T[];
}

export async function one<T = any>(text: string, params: any[] = []): Promise<T | null> {
  const rows = await query<T>(text, params);
  return rows[0] ?? null;
}

/**
 * 트랜잭션. 점수 동기화처럼 여러 행을 한 덩어리로 다뤄야 하는 곳에서 쓴다.
 * 중간에 실패하면 전부 되돌린다. 절반만 올라간 상태가 가장 위험하다.
 */
export async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/** 현재 열려 있는 차수 */
export async function currentRound(): Promise<number> {
  const row = await one<{ current_round: number }>(
    'SELECT current_round FROM system_state WHERE id = TRUE'
  );
  return row?.current_round ?? 1;
}

export type RoundState = {
  round: number;
  judge_count: number;
  weight: string;
  submission_closed_at: Date | null;
  judging_opened_at: Date | null;
  judging_ended_at: Date | null;
  sealed_at: Date | null;
  sealed_reason: string | null;
  force_sealed: boolean;
};

export async function roundState(round: number): Promise<RoundState | null> {
  return one<RoundState>('SELECT * FROM round_state WHERE round = $1', [round]);
}
