import { safeRouter } from '../safe';
import { z } from 'zod';
import { query, one, tx, currentRound, roundState } from '../db';
import { auth, requireCurrentRound } from '../auth';
import { publicUrl } from '../storage';

const r = safeRouter();
r.use(auth('judge'), requireCurrentRound);

/**
 * 자료 수신 (v5 §4-1)
 *
 * 심사위원이 화면을 열면 이 엔드포인트가 호출되고 응답이 기기에 통째로 저장된다.
 * 버튼이 없다. 사전 검토 행위가 곧 다운로드다.
 * 호출 자체가 last_fetch_at으로 기록되어 관리자가 미접속자를 사전에 확인한다.
 */
r.get('/bundle', async (req, res) => {
  const judgeId = req.user!.id;
  const round = await currentRound();

  const students = await query(`
    SELECT st.id                AS "studentId",
           st.student_no        AS "studentNo",
           st.name,
           sub.id               AS "submissionId",
           sub.is_submitted     AS "isSubmitted",
           sub.display_order    AS "order",
           sub.source_title     AS "sourceTitle",
           sub.source_author    AS "sourceAuthor",
           sub.source_synopsis  AS "sourceSynopsis",
           COALESCE(
             json_agg(
               json_build_object(
                 'artworkId', a.id, 'seq', a.seq, 'isPresent', a.is_present,
                 'title', a.title, 'field', a.field, 'overview', a.overview,
                 'keywords', array_remove(
                   ARRAY[a.keyword1,a.keyword2,a.keyword3,a.keyword4,a.keyword5], NULL),
                 'content', a.content,
                 'sizeW', a.size_w, 'sizeH', a.size_h, 'sizeD', a.size_d,
                 'material', a.material, 'imagePath', a.image_path
               ) ORDER BY a.seq
             ) FILTER (WHERE a.id IS NOT NULL), '[]'
           ) AS artworks
    FROM student st
    JOIN submission sub ON sub.student_id = st.id AND sub.round = $1
    LEFT JOIN artwork a ON a.submission_id = sub.id
    GROUP BY st.id, st.student_no, st.name, sub.id, sub.display_order
    ORDER BY sub.display_order NULLS LAST, st.student_no
  `, [round]);

  // 본인이 이미 매긴 점수. 현장에서 이어서 채점할 때 필요하다.
  const myScores = await query(`
    SELECT sc.artwork_id AS "artworkId", sc.grade, sc.is_final AS "isFinal", sc.saved_at AS "savedAt"
    FROM score sc WHERE sc.judge_id = $1 AND sc.round = $2
  `, [judgeId, round]);

  // 이전 회차에 본인이 준 등급만 (v5 §1-3). 다른 심사위원 점수는 어떤 경우에도 안 준다.
  const previousGrades = await query(`
    SELECT sc.round, s.student_id AS "studentId", a.seq, sc.grade
    FROM score sc
    JOIN artwork a ON a.id = sc.artwork_id
    JOIN submission s ON s.id = a.submission_id
    WHERE sc.judge_id = $1 AND sc.round < $2 AND sc.is_final
    ORDER BY sc.round, s.student_id, a.seq
  `, [judgeId, round]);

  // 내가 올린 우수작 후보. 다른 심사위원 것은 주지 않는다.
  const myNominations = await query<{ studentId: number }>(`
    SELECT student_id AS "studentId" FROM nomination
    WHERE judge_id = $1 AND round = $2 AND nominated
  `, [judgeId, round]);

  const session = await one<{ started_at: Date | null }>(
    'SELECT started_at FROM judge_session WHERE judge_id = $1 AND round = $2',
    [judgeId, round]
  );

  await query(`
    INSERT INTO judge_session (judge_id, round, last_fetch_at, pwa_installed)
    VALUES ($1, $2, now(), $3)
    ON CONFLICT (judge_id, round) DO UPDATE
      SET last_fetch_at = now(),
          pwa_installed = judge_session.pwa_installed OR EXCLUDED.pwa_installed
  `, [judgeId, round, req.header('X-Display-Mode') === 'standalone']);

  // 이미지는 완성된 공개 주소로 내려준다. 프런트엔드가 주소를 조립하지 않는다.
  for (const s of students as any[]) {
    for (const a of s.artworks) a.imagePath = publicUrl(a.imagePath);
  }

  res.json({
    round,
    fetchedAt: new Date().toISOString(),
    judgingStartedAt: session?.started_at ?? null,
    totalSlots: students.length * 3,
    students,
    myScores,
    myNominations: myNominations.map((n) => n.studentId),
    previousGrades,
  });
});

/**
 * 심사 시작 (v5 §7-1)
 * 관리자가 열어주지 않는다. 지하는 오프라인이라 신호가 닿지 않고
 * 순회 심사는 각자 다른 부스에서 시작하므로 동시 개시가 현실과 맞지 않는다.
 * 오프라인에서 누른 시각을 나중에 그대로 보낸다.
 */
r.post('/start', async (req, res) => {
  const body = z.object({ startedAt: z.string().datetime().optional() }).safeParse(req.body);
  const at = body.success && body.data.startedAt ? new Date(body.data.startedAt) : new Date();
  const round = await currentRound();

  await query(`
    INSERT INTO judge_session (judge_id, round, started_at)
    VALUES ($1, $2, $3)
    ON CONFLICT (judge_id, round) DO UPDATE
      SET started_at = LEAST(COALESCE(judge_session.started_at, EXCLUDED.started_at), EXCLUDED.started_at)
  `, [req.user!.id, round, at]);

  res.json({ ok: true, startedAt: at.toISOString() });
});

const SyncBody = z.object({
  startedAt: z.string().datetime().nullable().optional(),
  scores: z.array(z.object({
    artworkId: z.number().int(),
    grade: z.string(),
    isFinal: z.boolean(),
    savedAt: z.string().datetime(),
  })).max(500),
  /** 우수작 후보. 점수와 같은 통로로 보낸다. 오프라인에서 표시한 것이 그대로 올라온다. */
  nominations: z.array(z.object({
    studentId: z.number().int(),
    nominated: z.boolean(),
    savedAt: z.string().datetime(),
  })).max(200).optional(),
});

/**
 * 점수 동기화 (v5 §4-6, §8-1)
 *
 * 설계상 지켜야 할 것 셋.
 *
 * 1. 멱등이다. 같은 묶음을 몇 번 보내도 결과가 같다.
 *    연결이 불안정한 상황에서 재전송이 기본 동작이기 때문이다.
 * 2. 늦게 도착하는 것이 정상이다. 심사 종료(judging_ended_at)는 수집을 닫지 않는다.
 *    회차 마감(sealed_at) 전까지 계속 받는다. 종료 시점에 막으면
 *    귀가 후 올라오는 점수를 받을 방법이 없어진다.
 * 3. 충돌은 기기의 저장 시각으로 판정한다. 서버 도착 순서가 아니다.
 *    같은 심사위원이 두 기기를 쓸 일은 없지만 재전송 순서는 뒤집힐 수 있다.
 */
r.post('/sync', async (req, res) => {
  const parsed = SyncBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: '전송 형식이 올바르지 않습니다.' });

  const judgeId = req.user!.id;
  const round = await currentRound();
  const st = await roundState(round);

  if (st?.sealed_at) {
    // 마감된 회차는 받지 않는다. 다만 클라이언트가 데이터를 버리면 안 되므로 명시한다.
    return res.status(409).json({
      error: `${round}차 심사가 마감되어 점수를 받을 수 없습니다. 관리자에게 문의해 주세요.`,
      code: 'ROUND_SEALED',
      keepLocalData: true,
    });
  }

  /**
   * 이 회차에 채점할 수 있는 작품인지 먼저 확인한다.
   *
   * 점수의 회차를 '지금 열린 차수'에서 가져오면 안 된다.
   * 1차 작품에 매긴 점수가 2차 점수로 저장되어 두 회차 집계가 동시에 틀어진다.
   * 회차가 넘어간 뒤 옛 기기가 뒤늦게 점수를 보내면 실제로 그렇게 된다.
   *
   * 작품이 어느 회차의 것인지는 작품 자신이 안다. 그것과 맞지 않으면 받지 않는다.
   */
  const allowed = new Set(
    (await query<{ id: number }>(`
      SELECT a.id FROM artwork a
      JOIN submission s ON s.id = a.submission_id
      WHERE s.round = $1
    `, [round])).map((x) => x.id)
  );

  const outOfRound = parsed.data.scores.filter((s) => !allowed.has(s.artworkId));
  if (outOfRound.length === parsed.data.scores.length && outOfRound.length > 0) {
    // 통째로 다른 회차 것이면 회차가 바뀐 뒤 옛 자료로 보낸 경우다.
    return res.status(409).json({
      error: `${round}차 자료가 아닙니다. 화면을 새로 열어 자료를 다시 받아 주세요.`,
      code: 'ROUND_MISMATCH',
      keepLocalData: true,
    });
  }

  const result = await tx(async (c) => {
    if (parsed.data.startedAt) {
      await c.query(`
        INSERT INTO judge_session (judge_id, round, started_at, last_sync_at)
        VALUES ($1, $2, $3, now())
        ON CONFLICT (judge_id, round) DO UPDATE
          SET started_at = LEAST(COALESCE(judge_session.started_at, EXCLUDED.started_at), EXCLUDED.started_at),
              last_sync_at = now()
      `, [judgeId, round, parsed.data.startedAt]);
    } else {
      await c.query(`
        INSERT INTO judge_session (judge_id, round, last_sync_at) VALUES ($1, $2, now())
        ON CONFLICT (judge_id, round) DO UPDATE SET last_sync_at = now()
      `, [judgeId, round]);
    }

    const accepted: number[] = [];
    const rejected: { artworkId: number; reason: string }[] = [];
    let noms = 0;

    for (const s of parsed.data.scores) {
      if (!allowed.has(s.artworkId)) {
        rejected.push({ artworkId: s.artworkId, reason: `${round}차 작품이 아닙니다.` });
        continue;
      }
      try {
        await c.query(`
          INSERT INTO score (artwork_id, judge_id, round, grade, is_final, entry_type, saved_at, synced_at)
          VALUES ($1, $2, $3, $4, $5, 'judge', $6, now())
          ON CONFLICT (artwork_id, judge_id) DO UPDATE
            SET grade     = EXCLUDED.grade,
                is_final  = EXCLUDED.is_final,
                saved_at  = EXCLUDED.saved_at,
                synced_at = now()
            WHERE EXCLUDED.saved_at > score.saved_at
              AND score.entry_type = 'judge'
        `, [s.artworkId, judgeId, round, s.grade, s.isFinal, s.savedAt]);
        accepted.push(s.artworkId);
      } catch (e: any) {
        // 한 건이 실패해도 나머지는 살린다. 실패분은 기기에 남겨두고 다음에 다시 보낸다.
        rejected.push({ artworkId: s.artworkId, reason: e.message ?? '저장 실패' });
      }
    }
    // 후보도 점수와 같은 규칙을 따른다. 늦게 도착해도 받고, 기기의 저장 시각으로 판정한다.
    for (const n of parsed.data.nominations ?? []) {
      await c.query(`
        INSERT INTO nomination (round, judge_id, student_id, nominated, saved_at, synced_at)
        VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (round, judge_id, student_id) DO UPDATE
          SET nominated = EXCLUDED.nominated,
              saved_at  = EXCLUDED.saved_at,
              synced_at = now()
          WHERE EXCLUDED.saved_at > nomination.saved_at
      `, [round, judgeId, n.studentId, n.nominated, n.savedAt]);
      noms++;
    }

    return { accepted, rejected, nominations: noms };
  });

  res.json({ ...result, serverTime: new Date().toISOString() });
});

/** 기기가 자기 진행 상황을 확인할 때 쓴다. 분모는 90 고정이다. */
r.get('/progress', async (req, res) => {
  const round = await currentRound();
  const row = await one(`
    SELECT total_slots AS "totalSlots", filled, synced
    FROM v_judge_progress WHERE judge_id = $1 AND round = $2
  `, [req.user!.id, round]);
  res.json(row ?? { totalSlots: 0, filled: 0, synced: 0 });
});

export default r;
