import { Router } from 'express';
import { z } from 'zod';
import { query, one, tx, currentRound, roundState } from '../db';
import { auth, hash } from '../auth';

const r = Router();
r.use(auth('admin'));

const log = (c: any, action: string, target: string | null, reason: string | null) =>
  c.query('INSERT INTO admin_action (action, target, reason) VALUES ($1,$2,$3)', [action, target, reason]);

// ------------------------------------------------------------
// 심사 운영 — 4단계 진행 (v5 §8-1)
//   제출 마감 → 심사일 개시 → 심사 종료 → 회차 마감
// ------------------------------------------------------------

r.get('/state', async (_req, res) => {
  const round = await currentRound();
  const rounds = await query('SELECT * FROM round_state ORDER BY round');
  res.json({ currentRound: round, rounds });
});

/** 제출 마감. 심사일 개시 전까지는 되돌릴 수 있다. */
r.post('/round/:round/close-submission', async (req, res) => {
  const round = Number(req.params.round);
  const st = await roundState(round);
  if (!st) return res.status(404).json({ error: '회차를 찾을 수 없습니다.' });
  if (st.judging_opened_at) return res.status(409).json({ error: '심사일이 개시되어 되돌릴 수 없습니다.' });

  const notSubmitted = await query<{ name: string }>(`
    SELECT st.name FROM student st
    JOIN submission s ON s.student_id = st.id AND s.round = $1
    WHERE NOT s.is_submitted ORDER BY st.student_no
  `, [round]);

  await tx(async (c) => {
    await c.query('UPDATE round_state SET submission_closed_at = now() WHERE round = $1', [round]);
    await log(c, 'close_submission', `round:${round}`, null);
  });

  res.json({ ok: true, notSubmitted: notSubmitted.map(x => x.name) });
});

r.post('/round/:round/reopen-submission', async (req, res) => {
  const round = Number(req.params.round);
  const st = await roundState(round);
  if (st?.judging_opened_at) return res.status(409).json({ error: '심사일이 개시되어 되돌릴 수 없습니다.' });
  await tx(async (c) => {
    await c.query('UPDATE round_state SET submission_closed_at = NULL WHERE round = $1', [round]);
    await log(c, 'reopen_submission', `round:${round}`, null);
  });
  res.json({ ok: true });
});

/** 심사일 개시. 기록용이다. 채점은 심사위원이 각자 현장에서 연다. */
r.post('/round/:round/open-judging', async (req, res) => {
  const round = Number(req.params.round);
  await tx(async (c) => {
    await c.query('UPDATE round_state SET judging_opened_at = now() WHERE round = $1', [round]);
    await log(c, 'open_judging', `round:${round}`, null);
  });
  res.json({ ok: true });
});

/** 심사 종료. 현장 종료 기록일 뿐 수집은 계속 열려 있다 (v5 §8-1). */
r.post('/round/:round/end-judging', async (req, res) => {
  const round = Number(req.params.round);
  await tx(async (c) => {
    await c.query('UPDATE round_state SET judging_ended_at = now() WHERE round = $1', [round]);
    await log(c, 'end_judging', `round:${round}`, null);
  });
  res.json({ ok: true, note: '점수 수집은 계속 열려 있습니다. 회차 마감 전까지 늦게 도착하는 점수를 받습니다.' });
});

/**
 * 회차 마감. 원칙은 전원 수신 확인 후다.
 * 다만 기기 고장·분실로 점수가 끝내 오지 않으면 회차가 영구히 닫히지 않는다.
 * force와 사유를 받아 탈출 경로를 둔다 (v5 §8-2).
 */
r.post('/round/:round/seal', async (req, res) => {
  const round = Number(req.params.round);
  const body = z.object({
    force: z.boolean().optional(),
    reason: z.string().min(1).optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '요청 형식이 올바르지 않습니다.' });

  const pending = await query<{ name: string; missing: number }>(`
    SELECT name, (total_slots - filled)::int AS missing
    FROM v_judge_progress WHERE round = $1 AND filled < total_slots
  `, [round]);

  if (pending.length && !body.data.force) {
    return res.status(409).json({
      error: '아직 도착하지 않은 점수가 있습니다.',
      pending,
      hint: '해당 심사위원의 태블릿을 인터넷에 연결한 뒤 다시 시도하세요. 기기를 쓸 수 없다면 종이 심사지를 근거로 관리자 기입 후 강제 마감할 수 있습니다.',
    });
  }
  if (pending.length && body.data.force && !body.data.reason) {
    return res.status(400).json({ error: '강제 마감은 사유가 필요합니다.' });
  }

  await tx(async (c) => {
    await c.query(`
      UPDATE round_state
         SET sealed_at = now(), sealed_reason = $2, force_sealed = $3
       WHERE round = $1
    `, [round, body.data.reason ?? null, !!(pending.length && body.data.force)]);
    await log(c, pending.length ? 'force_seal' : 'seal', `round:${round}`, body.data.reason ?? null);
  });

  res.json({ ok: true, forced: !!(pending.length && body.data.force) });
});

r.post('/round/:round/unseal', async (req, res) => {
  const round = Number(req.params.round);
  const body = z.object({ reason: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '마감 해제는 사유가 필요합니다.' });
  await tx(async (c) => {
    await c.query('UPDATE round_state SET sealed_at = NULL, force_sealed = FALSE WHERE round = $1', [round]);
    await log(c, 'unseal', `round:${round}`, body.data.reason);
  });
  res.json({ ok: true });
});

/**
 * 차수 전환. 마감되지 않은 회차에서는 넘어가지 않는다.
 * 다음 회차의 제출·작품 껍데기를 만들어 학생 화면이 바로 열리게 한다.
 */
r.post('/round/switch', async (req, res) => {
  const body = z.object({ to: z.number().int().min(1).max(3) }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '전환할 차수를 지정해 주세요.' });
  const to = body.data.to;
  const from = await currentRound();

  if (to > from) {
    const st = await roundState(from);
    if (!st?.sealed_at) {
      return res.status(409).json({
        error: `${from}차가 마감되지 않았습니다. 회차 마감 후에 전환할 수 있습니다.`,
        code: 'ROUND_NOT_SEALED',
      });
    }
  }

  await tx(async (c) => {
    await c.query('UPDATE system_state SET current_round = $1, updated_at = now() WHERE id = TRUE', [to]);
    await c.query(
      `INSERT INTO submission (student_id, round) SELECT id, $1 FROM student
       ON CONFLICT (student_id, round) DO NOTHING`, [to]);
    await c.query(
      `INSERT INTO artwork (submission_id, seq)
       SELECT s.id, g.seq FROM submission s CROSS JOIN (VALUES (1),(2),(3)) g(seq)
       WHERE s.round = $1 ON CONFLICT (submission_id, seq) DO NOTHING`, [to]);
    await log(c, 'switch_round', `${from} -> ${to}`, null);
  });

  res.json({ ok: true, from, to, note: '심사위원과 학생은 전원 재로그인이 필요합니다.' });
});

// ------------------------------------------------------------
// 현황
// ------------------------------------------------------------

/** 점수 수신 현황. 분모는 90 고정이다 (v5 §6-7). */
r.get('/progress', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const judges = await query(`
    SELECT judge_id AS "judgeId", name, total_slots AS "totalSlots", filled, synced
    FROM v_judge_progress WHERE round = $1 ORDER BY name
  `, [round]);
  const sessions = await query(`
    SELECT j.name, s.started_at AS "startedAt", s.last_fetch_at AS "lastFetchAt",
           s.last_sync_at AS "lastSyncAt", s.pwa_installed AS "pwaInstalled"
    FROM judge j LEFT JOIN judge_session s ON s.judge_id = j.id AND s.round = $1
    ORDER BY j.name
  `, [round]);
  res.json({ round, judges, sessions });
});

/** 제출 현황 */
r.get('/submissions', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const rows = await query(`
    SELECT st.student_no AS "studentNo", st.name, st.pw_changed AS "pwChanged",
           s.is_submitted AS "isSubmitted", s.submitted_at AS "submittedAt",
           s.unlocked_at AS "unlockedAt",
           count(a.id) FILTER (WHERE a.is_present)::int AS "presentCount"
    FROM student st
    LEFT JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    GROUP BY st.id, s.id ORDER BY st.student_no
  `, [round]);
  res.json({ round, students: rows });
});

/** 마감 후 개별 학생만 다시 열기 */
r.post('/students/:studentNo/unlock', async (req, res) => {
  const body = z.object({ reason: z.string().min(1) }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '사유를 입력해 주세요.' });
  const round = await currentRound();

  await tx(async (c) => {
    await c.query(`
      UPDATE submission SET unlocked_at = now(), unlocked_reason = $3
      FROM student st
      WHERE submission.student_id = st.id AND st.student_no = $1 AND submission.round = $2
    `, [req.params.studentNo, round, body.data.reason]);
    await log(c, 'unlock_student', req.params.studentNo, body.data.reason);
  });
  res.json({ ok: true });
});

/** 학생 비밀번호 초기화. 학번으로 되돌리고 다음 로그인에서 다시 변경을 요구한다. */
r.post('/students/:studentNo/reset-password', async (req, res) => {
  const s = await one<{ id: number; student_no: string }>(
    'SELECT id, student_no FROM student WHERE student_no = $1', [req.params.studentNo]
  );
  if (!s) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });

  await tx(async (c) => {
    await c.query('UPDATE student SET pw_hash = $1, pw_changed = FALSE WHERE id = $2',
      [await hash(s.student_no), s.id]);
    await log(c, 'reset_password', s.student_no, null);
  });
  res.json({ ok: true });
});

// ------------------------------------------------------------
// 점수 관리 (v5 §8-5)
// ------------------------------------------------------------

/**
 * 관리자 기입.
 * 관리자는 심사위원을 대신해 입력할 뿐 자기 자격으로 점수를 주지 않는다.
 * 누구 몫인지 반드시 지정하고 사유 없이는 저장되지 않는다.
 * 작년 42.5점 사건이 시스템에 흔적을 남기지 않았던 이유가 이 경로의 부재였다.
 */
r.post('/score', async (req, res) => {
  const body = z.object({
    artworkId: z.number().int(),
    judgeId: z.number().int(),
    grade: z.string(),
    entryType: z.enum(['admin', 'paper']),
    reason: z.string().min(1, '사유는 필수입니다.'),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  const round = await one<{ round: number }>(`
    SELECT s.round FROM artwork a JOIN submission s ON s.id = a.submission_id WHERE a.id = $1
  `, [body.data.artworkId]);
  if (!round) return res.status(404).json({ error: '작품을 찾을 수 없습니다.' });

  const d = body.data;
  await tx(async (c) => {
    await c.query(`
      INSERT INTO score (artwork_id, judge_id, round, grade, is_final,
                         entry_type, entered_by, reason, saved_at, synced_at)
      VALUES ($1,$2,$3,$4,TRUE,$5,'관리자',$6, now(), now())
      ON CONFLICT (artwork_id, judge_id) DO UPDATE
        SET grade = EXCLUDED.grade, is_final = TRUE,
            entry_type = EXCLUDED.entry_type, entered_by = '관리자',
            reason = EXCLUDED.reason, saved_at = now(), synced_at = now()
    `, [d.artworkId, d.judgeId, round.round, d.grade, d.entryType, d.reason]);
    await log(c, 'manual_score', `artwork:${d.artworkId}/judge:${d.judgeId}`, d.reason);
  });

  res.json({ ok: true });
});

/**
 * 점수 표. 학생 × 작품 × 심사위원 매트릭스.
 * 미제출 작품과 미입력 셀을 구분해서 내려준다. 화면에서 색이 달라야 한다.
 */
r.get('/scores', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();

  const judges = await query(`
    SELECT j.id, j.name FROM judge j
    JOIN judge_round jr ON jr.judge_id = j.id AND jr.round = $1
    ORDER BY j.name
  `, [round]);

  const rows = await query(`
    SELECT st.id                AS "studentId",
           st.student_no        AS "studentNo",
           st.name,
           sub.is_submitted     AS "isSubmitted",
           a.id                 AS "artworkId",
           a.seq,
           a.title,
           a.is_present         AS "isPresent",
           sc.judge_id          AS "judgeId",
           sc.grade,
           sc.points,
           sc.entry_type        AS "entryType",
           sc.reason,
           sc.synced_at         AS "syncedAt"
    FROM student st
    JOIN submission sub ON sub.student_id = st.id AND sub.round = $1
    LEFT JOIN artwork a ON a.submission_id = sub.id
    LEFT JOIN score sc ON sc.artwork_id = a.id AND sc.is_final
    ORDER BY st.student_no, a.seq
  `, [round]);

  // 평면 결과를 학생 단위로 접는다. 프런트에서 매번 접는 것보다 여기가 낫다.
  const byStudent = new Map<number, any>();
  for (const r0 of rows) {
    if (!byStudent.has(r0.studentId)) {
      byStudent.set(r0.studentId, {
        studentId: r0.studentId, studentNo: r0.studentNo, name: r0.name,
        isSubmitted: r0.isSubmitted, artworks: new Map(),
      });
    }
    const s = byStudent.get(r0.studentId);
    if (!r0.artworkId) continue;
    if (!s.artworks.has(r0.seq)) {
      s.artworks.set(r0.seq, {
        artworkId: r0.artworkId, seq: r0.seq, title: r0.title,
        isPresent: r0.isPresent, scores: {} as Record<number, any>,
      });
    }
    if (r0.judgeId) {
      s.artworks.get(r0.seq).scores[r0.judgeId] = {
        grade: r0.grade, points: r0.points, entryType: r0.entryType,
        reason: r0.reason, synced: !!r0.syncedAt,
      };
    }
  }

  const students = [...byStudent.values()].map((s) => ({
    ...s, artworks: [...s.artworks.values()].sort((a: any, b: any) => a.seq - b.seq),
  }));

  const totals = await query(`
    SELECT student_id AS "studentId", round_score AS "roundScore"
    FROM v_student_round WHERE round = $1
  `, [round]);
  const totalBy = new Map(totals.map((t: any) => [t.studentId, t.roundScore]));

  res.json({
    round,
    judges,
    students: students.map((s) => ({ ...s, roundScore: totalBy.get(s.studentId) ?? 0 })),
  });
});

/**
 * 개별 점수 리셋.
 *
 * 작년에 심사위원이 저장한 점수를 고치지 못해 데이터베이스를 직접 연 일이 있었다.
 * 그 탈출구를 화면 안에 둔다.
 *
 * 서버에서 지우는 것만으로는 태블릿이 풀리지 않는다. 잠금은 기기 안에 있다.
 * 그래서 심사위원 앱이 자료를 받을 때 서버에 없는 점수를 기기에서도 지우도록
 * 맞춰뒀다. 심사위원이 인터넷에 연결되면 그 칸이 다시 열린다.
 * 지우기 전에 이력을 남기므로 무엇이 있었는지는 사라지지 않는다.
 */
r.post('/score/:artworkId/:judgeId/reset', async (req, res) => {
  const body = z.object({ reason: z.string().min(1, '사유는 필수입니다.') }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  const artworkId = Number(req.params.artworkId);
  const judgeId = Number(req.params.judgeId);

  const existing = await one<{ id: number; grade: string }>(
    'SELECT id, grade FROM score WHERE artwork_id = $1 AND judge_id = $2',
    [artworkId, judgeId]
  );
  if (!existing) return res.status(404).json({ error: '지울 점수가 없습니다.' });

  await tx(async (c) => {
    await c.query(
      `INSERT INTO score_history (score_id, artwork_id, judge_id, old_grade, new_grade, reason, changed_by)
       VALUES ($1, $2, $3, $4, NULL, $5, '관리자')`,
      [existing.id, artworkId, judgeId, existing.grade, body.data.reason]
    );
    await c.query('DELETE FROM score WHERE id = $1', [existing.id]);
    await log(c, 'reset_score', `artwork:${artworkId}/judge:${judgeId}`, body.data.reason);
  });

  res.json({ ok: true, removed: existing.grade });
});

/**
 * 학생 추가.
 * 계정과 제출 껍데기를 함께 만든다. 학생이 로그인하면 바로 빈 폼이 열린다.
 * 초기 비밀번호는 학번이며 첫 로그인에서 변경을 강제한다.
 */
r.post('/students', async (req, res) => {
  const body = z.object({
    studentNo: z.string().regex(/^\d{6,10}$/, '학번은 숫자 6~10자리입니다.'),
    name: z.string().min(1, '이름을 입력해 주세요.'),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  const dup = await one('SELECT 1 FROM student WHERE student_no = $1', [body.data.studentNo]);
  if (dup) return res.status(409).json({ error: '이미 등록된 학번입니다.' });

  try {
    const id = await tx(async (c) => {
      const { rows } = await c.query(
        'INSERT INTO student (student_no, name, pw_hash) VALUES ($1,$2,$3) RETURNING id',
        [body.data.studentNo, body.data.name, await hash(body.data.studentNo)]
      );
      const sid = rows[0].id as number;
      // 열려 있는 회차까지의 제출 껍데기를 만들어 둔다.
      await c.query(
        `INSERT INTO submission (student_id, round)
         SELECT $1, r.round FROM round_state r
         WHERE r.round <= (SELECT current_round FROM system_state WHERE id = TRUE)
         ON CONFLICT (student_id, round) DO NOTHING`, [sid]);
      await c.query(
        `INSERT INTO artwork (submission_id, seq)
         SELECT s.id, g.seq FROM submission s CROSS JOIN (VALUES (1),(2),(3)) g(seq)
         WHERE s.student_id = $1 ON CONFLICT (submission_id, seq) DO NOTHING`, [sid]);
      await log(c, 'add_student', body.data.studentNo, null);
      return sid;
    });
    res.json({ ok: true, id });
  } catch (e: any) {
    res.status(400).json({ error: e.message ?? '학생 등록에 실패했습니다.' });
  }
});

/**
 * 학생 삭제. 자퇴·제적 등으로 명단에서 빼야 할 때 쓴다.
 *
 * 제출물과 점수가 함께 사라진다. 되돌릴 수 없다.
 * 그래서 무엇이 지워지는지 먼저 세어 확인 창에 보여주고,
 * 사유를 받은 뒤에야 실행한다. 확인 없이 지우는 경로를 두지 않는다.
 */
r.get('/students/:studentNo/impact', async (req, res) => {
  const s = await one<{ id: number; name: string }>(
    'SELECT id, name FROM student WHERE student_no = $1', [req.params.studentNo]);
  if (!s) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });

  const counts = await one(`
    SELECT
      (SELECT count(*)::int FROM submission WHERE student_id = $1)                    AS "submissions",
      (SELECT count(*)::int FROM artwork a JOIN submission s ON s.id = a.submission_id
        WHERE s.student_id = $1 AND a.is_present)                                     AS "artworks",
      (SELECT count(*)::int FROM score sc JOIN artwork a ON a.id = sc.artwork_id
        JOIN submission s ON s.id = a.submission_id WHERE s.student_id = $1)          AS "scores"
  `, [s.id]);

  res.json({ name: s.name, ...counts });
});

r.delete('/students/:studentNo', async (req, res) => {
  const body = z.object({ reason: z.string().min(1, '사유는 필수입니다.') }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  const s = await one<{ id: number; name: string }>(
    'SELECT id, name FROM student WHERE student_no = $1', [req.params.studentNo]);
  if (!s) return res.status(404).json({ error: '학생을 찾을 수 없습니다.' });

  await tx(async (c) => {
    // 지워지기 전에 무엇이 있었는지 기록에 남긴다.
    await log(c, 'delete_student', `${req.params.studentNo} ${s.name}`, body.data.reason);
    await c.query('DELETE FROM student WHERE id = $1', [s.id]);
  });

  res.json({ ok: true, removed: s.name });
});

r.get('/score-history', async (_req, res) => {
  const rows = await query(`
    SELECT h.id, h.old_grade AS "oldGrade", h.new_grade AS "newGrade",
           h.reason, h.changed_by AS "changedBy", h.changed_at AS "changedAt",
           st.name AS "studentName", a.seq, j.name AS "judgeName",
           s.round
    FROM score_history h
    JOIN artwork a ON a.id = h.artwork_id
    JOIN submission s ON s.id = a.submission_id
    JOIN student st ON st.id = s.student_id
    JOIN judge j ON j.id = h.judge_id
    ORDER BY h.changed_at DESC LIMIT 200
  `);
  res.json({ history: rows });
});

// ------------------------------------------------------------
// 결과
// ------------------------------------------------------------

/** 가중 합산 결과. 세 회차가 모두 마감되기 전에는 확정할 수 없다. */
r.get('/results', async (_req, res) => {
  const unsealed = await query<{ round: number }>(
    'SELECT round FROM round_state WHERE sealed_at IS NULL ORDER BY round'
  );
  const forced = await query<{ round: number }>(
    'SELECT round FROM round_state WHERE force_sealed ORDER BY round'
  );
  const rows = await query(`
    SELECT student_no AS "studentNo", name, r1, r2, r3, final_score AS "finalScore"
    FROM v_final_score ORDER BY final_score DESC NULLS LAST
  `);
  res.json({
    canFinalize: unsealed.length === 0,
    unsealedRounds: unsealed.map(x => x.round),
    forceSealedRounds: forced.map(x => x.round),
    results: rows,
  });
});

// ------------------------------------------------------------
// 심사위원 관리
// ------------------------------------------------------------

r.get('/judges', async (_req, res) => {
  const rows = await query(`
    SELECT j.id, j.name, j.login_id AS "loginId",
           COALESCE(array_agg(jr.round ORDER BY jr.round) FILTER (WHERE jr.round IS NOT NULL), '{}') AS rounds
    FROM judge j LEFT JOIN judge_round jr ON jr.judge_id = j.id
    GROUP BY j.id ORDER BY j.name
  `);
  res.json({ judges: rows });
});

r.post('/judges', async (req, res) => {
  const body = z.object({
    name: z.string().min(1),
    loginId: z.string().min(3),
    password: z.string().min(6),
    rounds: z.array(z.number().int().min(1).max(3)).min(1),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  try {
    const id = await tx(async (c) => {
      const { rows } = await c.query(
        'INSERT INTO judge (name, login_id, pw_hash) VALUES ($1,$2,$3) RETURNING id',
        [body.data.name, body.data.loginId, await hash(body.data.password)]
      );
      for (const rd of body.data.rounds) {
        await c.query('INSERT INTO judge_round (judge_id, round) VALUES ($1,$2)', [rows[0].id, rd]);
      }
      await log(c, 'add_judge', body.data.loginId, null);
      return rows[0].id as number;
    });
    res.json({ ok: true, id });
  } catch (e: any) {
    res.status(400).json({ error: e.message ?? '심사위원 등록에 실패했습니다.' });
  }
});

// ------------------------------------------------------------
// 테스트 전용 (v5 §12 실기기 리허설)
// ------------------------------------------------------------

/**
 * 전체 초기화.
 *
 * 리허설을 여러 번 돌리려면 필요하지만 운영 중에 눌리면 끝이다.
 * 그래서 환경변수 ALLOW_RESET=true 일 때만 존재한다.
 * 심사 기간에는 Render 환경변수에서 이 값을 지운다. 그러면 라우트 자체가 없어져
 * 화면에 버튼이 보이지도 않고 주소를 직접 쳐도 404가 난다.
 *
 * 지우는 것은 심사 데이터뿐이다. 학생 명단·심사위원 계정·비밀번호는 남긴다.
 * 매번 계정을 다시 만들면 리허설이 아니라 셋업이 된다.
 */
export const resetEnabled = () => process.env.ALLOW_RESET === 'true';

r.get('/reset/status', (_req, res) => res.json({ enabled: resetEnabled() }));

if (resetEnabled()) {
  r.post('/reset', async (req, res) => {
    const body = z.object({
      confirm: z.literal('초기화', { errorMap: () => ({ message: '확인 문구가 일치하지 않습니다.' }) }),
      keepSubmissions: z.boolean().optional(),
    }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

    const summary = await tx(async (c) => {
      const before = await c.query('SELECT count(*)::int AS n FROM score');

      await c.query('DELETE FROM score_history');
      await c.query('DELETE FROM score');
      await c.query('DELETE FROM judge_session');
      await c.query('DELETE FROM admin_action');
      await c.query(`
        UPDATE round_state SET submission_closed_at = NULL, judging_opened_at = NULL,
               judging_ended_at = NULL, sealed_at = NULL, sealed_reason = NULL, force_sealed = FALSE
      `);
      await c.query('UPDATE system_state SET current_round = 1, updated_at = now()');

      if (!body.data.keepSubmissions) {
        await c.query('DELETE FROM artwork');
        await c.query('DELETE FROM submission WHERE round > 1');
        await c.query(`
          UPDATE submission SET source_title = NULL, source_author = NULL, source_synopsis = NULL,
                 is_submitted = FALSE, submitted_at = NULL, unlocked_at = NULL, unlocked_reason = NULL
        `);
        await c.query(`
          INSERT INTO submission (student_id, round) SELECT id, 1 FROM student
          ON CONFLICT (student_id, round) DO NOTHING
        `);
        await c.query(`
          INSERT INTO artwork (submission_id, seq)
          SELECT s.id, g.seq FROM submission s CROSS JOIN (VALUES (1),(2),(3)) g(seq)
          WHERE s.round = 1 ON CONFLICT (submission_id, seq) DO NOTHING
        `);
      }
      return { clearedScores: before.rows[0].n as number };
    });

    res.json({
      ok: true,
      ...summary,
      note: '심사위원 태블릿은 다음 접속 때 자동으로 맞춰집니다. 기기에 남은 점수도 함께 정리됩니다.',
    });
  });
}

export default r;
