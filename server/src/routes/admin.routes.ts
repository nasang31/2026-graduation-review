import { safeRouter } from '../safe';
import { z } from 'zod';
import { query, one, tx, currentRound, roundState } from '../db';
import { auth, hash } from '../auth';
import { publicUrl } from '../storage';
import { buildSheets, buildHandouts } from '../sheets';

const r = safeRouter();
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
           count(a.id) FILTER (WHERE a.is_present)::int AS "presentCount",
           COALESCE(
             json_agg(json_build_object('seq', a.seq, 'title', a.title, 'imagePath', a.image_path)
                      ORDER BY a.seq) FILTER (WHERE a.is_present), '[]'
           ) AS works
    FROM student st
    LEFT JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    GROUP BY st.id, s.id ORDER BY s.display_order NULLS LAST, st.student_no
  `, [round]);

  // 저장된 이미지를 그대로 보여준다. 새로 만들거나 쌓이는 것은 없다.
  for (const r0 of rows as any[]) {
    for (const w of r0.works) w.imagePath = publicUrl(w.imagePath);
  }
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
  try {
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
  } catch (e: any) {
    // 데이터베이스 규칙 위반(P0001)은 사람이 읽을 수 있는 한국어 문장이라 그대로 쓴다.
    // 그 밖의 제약 위반은 영어 원문이 나가므로 사람 말로 바꾼다.
    if (e?.code === '23503') {
      return res.status(400).json({ error: '해당 심사위원 또는 작품을 찾을 수 없습니다.' });
    }
    res.status(400).json({
      error: e?.code === 'P0001' ? e.message : '점수를 저장하지 못했습니다.',
    });
  }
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
    ORDER BY sub.display_order NULLS LAST, st.student_no, a.seq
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

// ------------------------------------------------------------
// 내보내기 (v5 §8-6)
// ------------------------------------------------------------

/**
 * CSV 한 줄 만들기.
 *
 * 엑셀은 BOM 없는 UTF-8을 한글로 못 읽는다. 파일이 깨져 보인다.
 * 그래서 응답 앞에 BOM을 붙인다. 쉼표·따옴표·줄바꿈이 든 값은 감싼다.
 */
const csvCell = (v: unknown) => {
  // 시각은 엑셀이 날짜로 알아보는 형식으로 바꾼다.
  // 기본 문자열은 'Wed Aug 26 2026 ...' 형태라 정렬도 계산도 되지 않는다.
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, '0');
    const d = new Date(v.getTime() + 9 * 3600 * 1000); // 한국 시각
    v = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ` +
        `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvBody = (rows: unknown[][]) =>
  '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

function sendCsv(res: any, filename: string, rows: unknown[][]) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(csvBody(rows));
}

/** ① 전체 백업 — 회차·심사위원별 원점수. 이의 제기에 대응할 근거가 된다. */
r.get('/export/full', async (_req, res) => {
  const rows = await query(`
    SELECT st.student_no, st.name, sc.round, a.seq, a.title,
           j.name AS judge, sc.grade, sc.points, sc.entry_type, sc.reason,
           sc.saved_at, sc.synced_at
    FROM score sc
    JOIN artwork a    ON a.id = sc.artwork_id
    JOIN submission s ON s.id = a.submission_id
    JOIN student st   ON st.id = s.student_id
    JOIN judge j      ON j.id = sc.judge_id
    ORDER BY sc.round, st.student_no, a.seq, j.name
  `);
  sendCsv(res, `졸업심사_전체백업_${new Date().toISOString().slice(0, 10)}.csv`, [
    ['학번', '이름', '회차', '작품', '작품명', '심사위원', '등급', '점수', '입력유형', '사유', '확정시각', '수신시각'],
    ...rows.map((x: any) => [
      x.student_no, x.name, x.round, x.seq, x.title, x.judge, x.grade, x.points,
      x.entry_type === 'judge' ? '심사위원' : x.entry_type === 'paper' ? '종이심사지' : '관리자',
      x.reason, x.saved_at, x.synced_at,
    ]),
  ]);
});

/** ② 성적용 — 학번·이름·최종점수. 세 회차가 모두 마감된 뒤에만 나간다. */
r.get('/export/final', async (_req, res) => {
  const unsealed = await query<{ round: number }>(
    'SELECT round FROM round_state WHERE sealed_at IS NULL ORDER BY round');
  if (unsealed.length) {
    return res.status(409).json({
      error: `${unsealed.map((u) => u.round).join('·')}차가 마감되지 않았습니다. 세 회차가 모두 마감된 뒤에 내보낼 수 있습니다.`,
    });
  }
  const rows = await query(`
    SELECT student_no, name, r1, r2, r3, final_score FROM v_final_score
    ORDER BY student_no
  `);
  sendCsv(res, `졸업심사_성적_${new Date().toISOString().slice(0, 10)}.csv`, [
    ['학번', '이름', '1차', '2차', '3차', '최종'],
    ...rows.map((x: any) => [x.student_no, x.name, x.r1, x.r2, x.r3, x.final_score]),
  ]);
});

/** ③ 제출 현황 — 회차별 학생 제출 상태. 마감 직전 점검용. */
r.get('/export/submissions', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const rows = await query(`
    SELECT st.student_no, st.name, s.is_submitted, s.submitted_at,
           s.source_title, s.source_author,
           count(a.id) FILTER (WHERE a.is_present)::int AS present,
           string_agg(CASE WHEN a.is_present THEN a.seq || '. ' || a.title END, ' / '
                      ORDER BY a.seq) AS titles
    FROM student st
    LEFT JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    GROUP BY st.id, s.id ORDER BY st.student_no
  `, [round]);
  sendCsv(res, `졸업심사_${round}차_제출현황.csv`, [
    ['학번', '이름', '제출', '제출시각', '원작', '작가', '작품수', '작품명'],
    ...rows.map((x: any) => [
      x.student_no, x.name, x.is_submitted ? '완료' : '미제출', x.submitted_at,
      x.source_title, x.source_author, `${x.present} / 3`, x.titles,
    ]),
  ]);
});

// ------------------------------------------------------------


/**
 * 해당 회차의 제출 껍데기를 확보한다.
 *
 * 제출 행은 원래 차수 전환 시점에 만들어진다.
 * 그런데 순서는 그 전에 미리 짜 두고 싶은 것이 자연스럽다.
 * 행이 없으면 순서를 넣을 자리도 없으므로 필요할 때 만들어 둔다.
 * 이미 있으면 아무 일도 하지 않는다.
 */
async function ensureRound(c: any, round: number) {
  await c.query(
    `INSERT INTO submission (student_id, round) SELECT id, $1 FROM student
     ON CONFLICT (student_id, round) DO NOTHING`, [round]);
  await c.query(
    `INSERT INTO artwork (submission_id, seq)
     SELECT s.id, g.seq FROM submission s CROSS JOIN (VALUES (1),(2),(3)) g(seq)
     WHERE s.round = $1 ON CONFLICT (submission_id, seq) DO NOTHING`, [round]);
}

// ------------------------------------------------------------
// 심사 순서
// ------------------------------------------------------------

/**
 * 회차별 심사 순서.
 *
 * 관리자가 정하고 심사위원 전원이 같은 순서를 따른다.
 * 회차마다 따로 정한다. 1차에서 본 순서를 3차에도 그대로 쓸 이유가 없다.
 * 정하지 않으면 학번 순으로 보인다.
 */
r.get('/order', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const rows = await query(`
    SELECT st.student_no AS "studentNo", st.name,
           s.display_order AS "order",
           s.is_submitted AS "isSubmitted",
           count(a.id) FILTER (WHERE a.is_present)::int AS "presentCount"
    FROM student st
    LEFT JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    GROUP BY st.id, s.id
    ORDER BY s.display_order NULLS LAST, st.student_no
  `, [round]);
  res.json({ round, students: rows });
});

r.put('/order', async (req, res) => {
  const body = z.object({
    round: z.number().int().min(1).max(3),
    orders: z.array(z.object({
      studentNo: z.string(),
      order: z.number().int().min(1).nullable(),
    })),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '요청 형식이 올바르지 않습니다.' });

  // 같은 번호가 둘이면 순서가 무의미해진다. 저장 전에 잡는다.
  const used = body.data.orders.map((o) => o.order).filter((n): n is number => n !== null);
  const dup = used.filter((n, i) => used.indexOf(n) !== i);
  if (dup.length) {
    return res.status(400).json({ error: `${[...new Set(dup)].join(', ')}번이 중복됩니다.` });
  }

  await tx(async (c) => {
    await ensureRound(c, body.data.round);
    // 한 번 비운 뒤 다시 넣는다. 중간 상태에서 고유 제약에 걸리는 것을 막는다.
    await c.query('UPDATE submission SET display_order = NULL WHERE round = $1', [body.data.round]);
    for (const o of body.data.orders) {
      if (o.order === null) continue;
      await c.query(`
        UPDATE submission SET display_order = $3
        FROM student st
        WHERE submission.student_id = st.id AND st.student_no = $1 AND submission.round = $2
      `, [o.studentNo, body.data.round, o.order]);
    }
    await log(c, 'set_order', `round:${body.data.round}`, `${used.length}명 지정`);
  });

  res.json({ ok: true, assigned: used.length });
});

/** 학번 순으로 되돌린다. 처음 짤 때의 출발점으로 쓴다. */
r.post('/order/reset', async (req, res) => {
  const body = z.object({ round: z.number().int().min(1).max(3) }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '회차를 지정해 주세요.' });

  await tx(async (c) => {
    await ensureRound(c, body.data.round);
    await c.query('UPDATE submission SET display_order = NULL WHERE round = $1', [body.data.round]);
    await c.query(`
      UPDATE submission s SET display_order = t.rn
      FROM (SELECT s2.id, row_number() OVER (ORDER BY st.student_no) AS rn
            FROM submission s2 JOIN student st ON st.id = s2.student_id
            WHERE s2.round = $1) t
      WHERE s.id = t.id
    `, [body.data.round]);
    await log(c, 'reset_order', `round:${body.data.round}`, '학번 순으로 초기화');
  });
  res.json({ ok: true });
});

/**
 * 심사위원 수정.
 * 이름·아이디·참여 회차를 고치고, 비밀번호는 넣었을 때만 바꾼다.
 * 비밀번호는 해시로 저장되어 되돌려 볼 수 없으므로 조회는 제공하지 않는다.
 */
r.patch('/judges/:id', async (req, res) => {
  const body = z.object({
    name: z.string().min(1).optional(),
    loginId: z.string().min(3).optional(),
    password: z.string().min(6, '비밀번호는 6자 이상이어야 합니다.').optional(),
    rounds: z.array(z.number().int().min(1).max(3)).min(1, '참여 회차를 하나 이상 지정해 주세요.').optional(),
  }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: body.error.issues[0].message });

  const id = Number(req.params.id);
  const j = await one<{ id: number }>('SELECT id FROM judge WHERE id = $1', [id]);
  if (!j) return res.status(404).json({ error: '심사위원을 찾을 수 없습니다.' });

  const d = body.data;
  try {
    await tx(async (c) => {
      if (d.name)    await c.query('UPDATE judge SET name = $2 WHERE id = $1', [id, d.name]);
      if (d.loginId) await c.query('UPDATE judge SET login_id = $2 WHERE id = $1', [id, d.loginId]);
      if (d.password) {
        await c.query('UPDATE judge SET pw_hash = $2 WHERE id = $1', [id, await hash(d.password)]);
      }
      if (d.rounds) {
        // 이미 점수를 매긴 회차는 뺄 수 없다. 빼면 그 점수를 조회할 길이 사라진다.
        const locked = await c.query(
          'SELECT DISTINCT round FROM score WHERE judge_id = $1 ORDER BY round', [id]);
        const missing = locked.rows.map((x: any) => x.round).filter((rd: number) => !d.rounds!.includes(rd));
        if (missing.length) {
          throw new Error(`${missing.join('·')}차에 이미 매긴 점수가 있어 참여 회차에서 뺄 수 없습니다.`);
        }
        await c.query('DELETE FROM judge_round WHERE judge_id = $1', [id]);
        for (const rd of d.rounds) {
          await c.query('INSERT INTO judge_round (judge_id, round) VALUES ($1,$2)', [id, rd]);
        }
      }
      await log(c, 'edit_judge', `judge:${id}`, d.password ? '비밀번호 변경 포함' : null);
    });
    res.json({ ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e.message ?? '수정에 실패했습니다.' });
  }
});

/**
 * 심사위원 삭제.
 *
 * 이미 매긴 점수가 있으면 막는다. 심사위원이 사라지면 그 점수가
 * 누구 것인지 알 수 없게 되고, 이의가 제기됐을 때 설명할 방법이 없다.
 * 정말 지워야 한다면 점수 탭에서 먼저 칸을 비운 뒤에 지운다.
 */
r.delete('/judges/:id', async (req, res) => {
  const id = Number(req.params.id);
  const j = await one<{ name: string }>('SELECT name FROM judge WHERE id = $1', [id]);
  if (!j) return res.status(404).json({ error: '심사위원을 찾을 수 없습니다.' });

  const n = await one<{ n: number }>(
    'SELECT count(*)::int AS n FROM score WHERE judge_id = $1', [id]);
  if ((n?.n ?? 0) > 0) {
    return res.status(409).json({
      error: `이미 매긴 점수가 ${n!.n}건 있어 삭제할 수 없습니다.`,
      hint: '점수 탭에서 해당 칸을 먼저 비운 뒤 다시 시도하세요.',
      scores: n!.n,
    });
  }

  await tx(async (c) => {
    await log(c, 'delete_judge', `${id} ${j.name}`, null);
    await c.query('DELETE FROM judge WHERE id = $1', [id]);
  });
  res.json({ ok: true, removed: j.name });
});

/**
 * 비밀번호가 준비되지 않은 학생 찾기.
 *
 * 시드로 명단을 넣으면 비밀번호 자리에 자리표시자가 들어간다.
 * 그 상태로는 학번을 정확히 입력해도 로그인이 안 된다.
 * 학생은 자기가 잘못 친 줄 알고, 관리자는 왜 안 되는지 알 수 없다.
 *
 * 배포 문서의 한 단계로 두었더니 실제로 빠뜨렸다.
 * 사람이 기억해야 하는 절차로 남겨두면 안 되는 종류의 일이다.
 * 화면에서 확인하고 한 번에 처리할 수 있게 한다.
 */
r.get('/students/password-status', async (_req, res) => {
  const rows = await query<{ studentNo: string; name: string }>(`
    SELECT student_no AS "studentNo", name FROM student
    WHERE pw_hash NOT LIKE '$2%' OR length(pw_hash) < 50
    ORDER BY student_no
  `);
  res.json({ broken: rows, total: rows.length });
});

/** 준비되지 않은 학생의 비밀번호를 학번으로 한 번에 만든다. */
r.post('/students/password-init', async (req, res) => {
  const body = z.object({ all: z.boolean().optional() }).safeParse(req.body);
  const all = body.success && body.data.all;

  const targets = await query<{ id: number; student_no: string }>(
    all
      ? 'SELECT id, student_no FROM student ORDER BY student_no'
      : `SELECT id, student_no FROM student
         WHERE pw_hash NOT LIKE '$2%' OR length(pw_hash) < 50
         ORDER BY student_no`
  );

  await tx(async (c) => {
    for (const s of targets) {
      await c.query('UPDATE student SET pw_hash = $1, pw_changed = FALSE WHERE id = $2',
        [await hash(s.student_no), s.id]);
    }
    await log(c, 'init_passwords', all ? '전체' : '미설정분', `${targets.length}명`);
  });

  res.json({ ok: true, count: targets.length });
});

// ------------------------------------------------------------
// 우수작 후보
// ------------------------------------------------------------

/**
 * 우수작 협의 자료.
 *
 * 점수 순으로 정렬하지 않는다. **추천 수 순으로** 정렬한다.
 * 우수작은 점수로 정해지지 않고 협의로 정해지며 3등이 뽑히기도 한다.
 * 점수 순으로 늘어놓으면 그 화면 자체가 '1등이 우수작'이라고 말하게 된다.
 *
 * 점수는 함께 보여주되 판단의 재료 중 하나로 둔다.
 * 누가 누구를 올렸는지 이름까지 보여준다. 협의는 그 이야기부터 시작한다.
 */
r.get('/nominations', async (req, res) => {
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
           COALESCE(vr.round_score, 0)                       AS "roundScore",
           COALESCE(vf.final_score, 0)                       AS "finalScore",
           COALESCE(array_agg(j.name ORDER BY j.name)
                    FILTER (WHERE n.nominated), '{}')        AS "by",
           count(*) FILTER (WHERE n.nominated)::int          AS "count"
    FROM student st
    LEFT JOIN nomination n ON n.student_id = st.id AND n.round = $1
    LEFT JOIN judge j      ON j.id = n.judge_id
    LEFT JOIN v_student_round vr ON vr.student_id = st.id AND vr.round = $1
    LEFT JOIN v_final_score  vf ON vf.student_no = st.student_no
    GROUP BY st.id, st.student_no, st.name, vr.round_score, vf.final_score
    ORDER BY count(*) FILTER (WHERE n.nominated) DESC,
             COALESCE(vr.round_score, 0) DESC,
             st.student_no
  `, [round]);

  // 심사위원별로 몇 명을 올렸는지. 5~7명이 관례다.
  const perJudge = await query(`
    SELECT j.name, count(*) FILTER (WHERE n.nominated)::int AS "count"
    FROM judge j
    JOIN judge_round jr ON jr.judge_id = j.id AND jr.round = $1
    LEFT JOIN nomination n ON n.judge_id = j.id AND n.round = $1
    GROUP BY j.id, j.name ORDER BY j.name
  `, [round]);

  res.json({
    round,
    judges,
    perJudge,
    students: rows.filter((r0: any) => r0.count > 0),
    none: rows.filter((r0: any) => r0.count === 0).length,
  });
});

r.get('/export/nominations', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const rows = await query(`
    SELECT st.student_no, st.name,
           count(*) FILTER (WHERE n.nominated)::int AS cnt,
           string_agg(j.name, ', ' ORDER BY j.name) FILTER (WHERE n.nominated) AS by,
           COALESCE(vr.round_score, 0) AS score
    FROM student st
    LEFT JOIN nomination n ON n.student_id = st.id AND n.round = $1
    LEFT JOIN judge j ON j.id = n.judge_id
    LEFT JOIN v_student_round vr ON vr.student_id = st.id AND vr.round = $1
    GROUP BY st.id, st.student_no, st.name, vr.round_score
    HAVING count(*) FILTER (WHERE n.nominated) > 0
    ORDER BY cnt DESC, score DESC, st.student_no
  `, [round]);
  sendCsv(res, `우수작_후보_${round}차.csv`, [
    ['학번', '이름', '추천 수', '추천한 심사위원', `${round}차 점수`],
    ...rows.map((x: any) => [x.student_no, x.name, x.cnt, x.by, x.score]),
  ]);
});

/**
 * 종이 심사서.
 *
 * 태블릿이 죽거나 배터리가 나갔을 때의 대비책이다.
 * 심사 순서대로 나오고 화면과 같은 항목을 같은 순서로 싣는다.
 * 심사위원이 종이와 화면을 오가며 다른 것을 보게 하면 안 된다.
 */
r.get('/print/sheets', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();

  const grades = await query<{ grade: string }>(
    'SELECT grade FROM grade_scale ORDER BY sort_order');

  const rows = await query(`
    SELECT s.display_order AS "order",
           st.student_no    AS "studentNo",
           st.name,
           s.source_title   AS "sourceTitle",
           s.source_author  AS "sourceAuthor",
           COALESCE(
             json_agg(json_build_object(
               'seq', a.seq, 'isPresent', a.is_present, 'title', a.title,
               'field', a.field, 'overview', a.overview, 'imagePath', a.image_path
             ) ORDER BY a.seq) FILTER (WHERE a.id IS NOT NULL), '[]'
           ) AS artworks
    FROM student st
    JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    GROUP BY st.id, st.student_no, st.name, s.display_order, s.source_title, s.source_author
    ORDER BY s.display_order NULLS LAST, st.student_no
  `, [round]);

  for (const r0 of rows as any[]) {
    for (const a of r0.artworks) a.imageUrl = publicUrl(a.imagePath);
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(buildSheets(round, rows as any, grades.map((g) => g.grade)));
});

// ------------------------------------------------------------
// 회차별 점수표
// ------------------------------------------------------------

/** 작품명과 작품별 평균, 회차 평균을 한 줄에 담는다. 학생 화면과 같은 형식이다. */
async function scoreboard(round: number) {
  const rows = await query(`
    SELECT st.student_no AS "studentNo",
           st.name,
           s.display_order AS "order",
           MAX(CASE WHEN a.seq = 1 THEN a.title END) AS "t1",
           MAX(CASE WHEN a.seq = 2 THEN a.title END) AS "t2",
           MAX(CASE WHEN a.seq = 3 THEN a.title END) AS "t3",
           bool_or(a.seq = 1 AND a.is_present) AS "p1",
           bool_or(a.seq = 2 AND a.is_present) AS "p2",
           bool_or(a.seq = 3 AND a.is_present) AS "p3",
           MAX(CASE WHEN a.seq = 1 THEN v.avg_points END) AS "s1",
           MAX(CASE WHEN a.seq = 2 THEN v.avg_points END) AS "s2",
           MAX(CASE WHEN a.seq = 3 THEN v.avg_points END) AS "s3",
           MAX(CASE WHEN a.seq = 1 THEN v.judged_count END) AS "n1",
           MAX(CASE WHEN a.seq = 2 THEN v.judged_count END) AS "n2",
           MAX(CASE WHEN a.seq = 3 THEN v.judged_count END) AS "n3",
           COALESCE(MAX(sr.round_score), 0) AS "roundScore"
    FROM student st
    JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    LEFT JOIN v_artwork_score v ON v.artwork_id = a.id
    LEFT JOIN v_student_round sr ON sr.student_id = st.id AND sr.round = $1
    GROUP BY st.id, st.student_no, st.name, s.display_order
    ORDER BY s.display_order NULLS LAST, st.student_no
  `, [round]);

  // 미제출 작품은 0점이 아니라 '미제출'이다.
  // 0으로 보이면 심사위원이 0점을 준 것으로 읽힌다. 둘은 전혀 다른 이야기다.
  return rows.map((r: any) => ({
    studentNo: r.studentNo, name: r.name, order: r.order,
    works: [1, 2, 3].map((i) => ({
      seq: i,
      title: r[`t${i}`],
      isPresent: !!r[`p${i}`],
      score: r[`p${i}`] ? Number(r[`s${i}`] ?? 0) : null,
      judged: Number(r[`n${i}`] ?? 0),
    })),
    roundScore: Number(r.roundScore),
  }));
}

r.get('/scoreboard', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const st = await roundState(round);
  res.json({
    round,
    sealed: !!st?.sealed_at,
    forceSealed: !!st?.force_sealed,
    students: await scoreboard(round),
  });
});

r.get('/export/scoreboard', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const rows = await scoreboard(round);
  const cell = (w: any) => (w.isPresent ? w.score.toFixed(1) : '미제출');
  sendCsv(res, `졸업심사_${round}차_점수표.csv`, [
    ['학번', '이름', '작품1', '점수', '작품2', '점수', '작품3', '점수', `${round}차 평균`],
    ...rows.map((r0) => [
      r0.studentNo, r0.name,
      r0.works[0].title ?? '', cell(r0.works[0]),
      r0.works[1].title ?? '', cell(r0.works[1]),
      r0.works[2].title ?? '', cell(r0.works[2]),
      r0.roundScore.toFixed(2),
    ]),
  ]);
});

/**
 * 수업용 배포지.
 *
 * 심사 후 수업에서 학생이 자기 제출물을 보며 다음 회차를 준비하는 데 쓴다.
 * 점수는 싣지 않는다. 학생 화면에서 따로 본다.
 *
 * `studentNo`를 주면 그 학생 한 명만 뽑는다.
 * 90장 중 한 장이 잘못 나왔을 때 전체를 다시 인쇄하지 않아도 된다.
 */
r.get('/print/handouts', async (req, res) => {
  const round = Number(req.query.round) || await currentRound();
  const only = typeof req.query.studentNo === 'string' ? req.query.studentNo : null;

  const rows = await query(`
    SELECT st.student_no   AS "studentNo",
           st.name,
           s.source_title    AS "sourceTitle",
           s.source_author   AS "sourceAuthor",
           s.source_synopsis AS "sourceSynopsis",
           COALESCE(
             json_agg(json_build_object(
               'seq', a.seq, 'isPresent', a.is_present, 'title', a.title,
               'field', a.field, 'overview', a.overview,
               'keywords', ARRAY[a.keyword1,a.keyword2,a.keyword3,a.keyword4,a.keyword5],
               'content', a.content,
               'sizeW', a.size_w, 'sizeH', a.size_h, 'sizeD', a.size_d,
               'material', a.material, 'imagePath', a.image_path
             ) ORDER BY a.seq) FILTER (WHERE a.id IS NOT NULL), '[]'
           ) AS artworks
    FROM student st
    JOIN submission s ON s.student_id = st.id AND s.round = $1
    LEFT JOIN artwork a ON a.submission_id = s.id
    WHERE ($2::text IS NULL OR st.student_no = $2)
    GROUP BY st.id, st.student_no, st.name, s.display_order,
             s.source_title, s.source_author, s.source_synopsis
    ORDER BY s.display_order NULLS LAST, st.student_no
  `, [round, only]);

  if (!rows.length) {
    return res.status(404).json({ error: '해당하는 학생이 없습니다.' });
  }

  for (const r0 of rows as any[]) {
    for (const a of r0.artworks) a.imageUrl = publicUrl(a.imagePath);
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(buildHandouts(round, rows as any));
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
