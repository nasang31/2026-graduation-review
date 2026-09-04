import { safeRouter } from '../safe';
import { z } from 'zod';
import multer from 'multer';
import sharp from 'sharp';
import { upload as uploadToStorage, publicUrl } from '../storage';
import { query, one, tx, currentRound, roundState } from '../db';
import { auth } from '../auth';

const r = safeRouter();
r.use(auth('student'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

/** 제출 가능 여부. 마감됐으면 관리자가 개별로 열어준 경우에만 통과한다. */
async function editable(studentId: number, round: number) {
  const st = await roundState(round);
  const sub = await one<{ id: number; is_submitted: boolean; unlocked_at: Date | null }>(
    'SELECT id, is_submitted, unlocked_at FROM submission WHERE student_id = $1 AND round = $2',
    [studentId, round]
  );
  if (!sub) return { ok: false as const, error: '제출 항목이 준비되지 않았습니다. 관리자에게 문의해 주세요.' };
  if (st?.submission_closed_at && !sub.unlocked_at) {
    return { ok: false as const, error: '제출이 마감되었습니다.' };
  }
  return { ok: true as const, sub };
}

/** 현재 회차 제출물 조회 */
r.get('/submission', async (req, res) => {
  const round = await currentRound();
  const st = await roundState(round);

  const sub = await one(`
    SELECT sub.id, sub.round,
           sub.source_title    AS "sourceTitle",
           sub.source_author   AS "sourceAuthor",
           sub.source_synopsis AS "sourceSynopsis",
           sub.is_submitted    AS "isSubmitted",
           sub.submitted_at    AS "submittedAt",
           sub.unlocked_at     AS "unlockedAt",
           COALESCE(
             json_agg(
               json_build_object(
                 'seq', a.seq, 'title', a.title, 'field', a.field,
                 'overview', a.overview,
                 'keywords', ARRAY[a.keyword1,a.keyword2,a.keyword3,a.keyword4,a.keyword5],
                 'content', a.content,
                 'sizeW', a.size_w, 'sizeH', a.size_h, 'sizeD', a.size_d,
                 'material', a.material, 'imagePath', a.image_path,
                 'isPresent', a.is_present
               ) ORDER BY a.seq
             ) FILTER (WHERE a.id IS NOT NULL), '[]'
           ) AS artworks
    FROM submission sub
    LEFT JOIN artwork a ON a.submission_id = sub.id
    WHERE sub.student_id = $1 AND sub.round = $2
    GROUP BY sub.id
  `, [req.user!.id, round]);

  /**
   * 이미 올린 사진을 학생이 다시 볼 수 있게 완성된 주소로 내려준다.
   *
   * 이것이 없으면 제출 후 다시 들어왔을 때 무슨 사진을 올렸는지 알 수 없다.
   * 방금 고른 파일은 브라우저가 기억하지만 화면을 새로 열면 사라진다.
   * 수정하러 들어온 학생이 가장 먼저 확인하고 싶은 것이 이 사진이다.
   */
  if (sub) {
    for (const a of (sub as any).artworks) a.imageUrl = publicUrl(a.imagePath);
  }

  res.json({
    round,
    closed: !!st?.submission_closed_at,
    submission: sub,
  });
});

const SaveBody = z.object({
  sourceTitle: z.string().max(200).nullable().optional(),
  sourceAuthor: z.string().max(200).nullable().optional(),
  sourceSynopsis: z.string().nullable().optional(),
  artworks: z.array(z.object({
    seq: z.number().int().min(1).max(3),
    title: z.string().max(200).nullable().optional(),
    field: z.enum(['공간설계', '오브제', '디지로그', '3D 프레젠테이션']).nullable().optional(),
    overview: z.string().nullable().optional(),
    keywords: z.array(z.string().nullable()).max(5).optional(),
    content: z.string().nullable().optional(),
    sizeW: z.number().int().nullable().optional(),
    sizeH: z.number().int().nullable().optional(),
    sizeD: z.number().int().nullable().optional(),
    material: z.string().max(200).nullable().optional(),
  })).max(3).optional(),
});

/** 임시 저장. 제출과 별개다. 횟수 제한 없다. */
r.put('/submission', async (req, res) => {
  const body = SaveBody.safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '입력 형식이 올바르지 않습니다.' });

  const round = await currentRound();
  const chk = await editable(req.user!.id, round);
  if (!chk.ok) return res.status(403).json({ error: chk.error });

  await tx(async (c) => {
    await c.query(`
      UPDATE submission
         SET source_title = COALESCE($2, source_title),
             source_author = COALESCE($3, source_author),
             source_synopsis = COALESCE($4, source_synopsis),
             updated_at = now()
       WHERE id = $1
    `, [chk.sub.id, body.data.sourceTitle, body.data.sourceAuthor, body.data.sourceSynopsis]);

    for (const a of body.data.artworks ?? []) {
      const k = a.keywords ?? [];
      await c.query(`
        INSERT INTO artwork (submission_id, seq, title, field, overview,
                             keyword1, keyword2, keyword3, keyword4, keyword5,
                             content, size_w, size_h, size_d, material)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (submission_id, seq) DO UPDATE SET
          title=EXCLUDED.title, field=EXCLUDED.field, overview=EXCLUDED.overview,
          keyword1=EXCLUDED.keyword1, keyword2=EXCLUDED.keyword2, keyword3=EXCLUDED.keyword3,
          keyword4=EXCLUDED.keyword4, keyword5=EXCLUDED.keyword5,
          content=EXCLUDED.content, size_w=EXCLUDED.size_w, size_h=EXCLUDED.size_h,
          size_d=EXCLUDED.size_d, material=EXCLUDED.material
      `, [chk.sub.id, a.seq, a.title ?? null, a.field ?? null, a.overview ?? null,
          k[0] ?? null, k[1] ?? null, k[2] ?? null, k[3] ?? null, k[4] ?? null,
          a.content ?? null, a.sizeW ?? null, a.sizeH ?? null, a.sizeD ?? null, a.material ?? null]);
    }
  });

  res.json({ ok: true });
});

/**
 * 대표 이미지 업로드. 어떤 크기로 올려도 서버에서 1000px WebP로 줄인다 (v5 §4-4).
 * 심사위원 태블릿이 회차당 이 이미지 90장을 통째로 저장하므로 크기가 곧 성패다.
 */
r.post('/submission/artwork/:seq/image', upload.single('image'), async (req, res) => {
  const seq = Number(req.params.seq);
  if (![1, 2, 3].includes(seq)) return res.status(400).json({ error: '작품 번호가 올바르지 않습니다.' });
  if (!req.file) return res.status(400).json({ error: '이미지 파일이 없습니다.' });

  const round = await currentRound();
  const chk = await editable(req.user!.id, round);
  if (!chk.ok) return res.status(403).json({ error: chk.error });

  const webp = await sharp(req.file.buffer)
    .rotate()
    .resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();

  const student = await one<{ student_no: string }>(
    'SELECT student_no FROM student WHERE id = $1', [req.user!.id]
  );
  const path = `r${round}/${student!.student_no}_${seq}.webp`;

  try {
    await uploadToStorage(path, webp, 'image/webp');
  } catch (e: any) {
    return res.status(500).json({ error: e.message ?? '이미지 저장에 실패했습니다. 다시 시도해 주세요.' });
  }

  await query(
    `INSERT INTO artwork (submission_id, seq, image_path) VALUES ($1,$2,$3)
     ON CONFLICT (submission_id, seq) DO UPDATE SET image_path = EXCLUDED.image_path`,
    [chk.sub.id, seq, path]
  );

  res.json({ ok: true, imagePath: path, imageUrl: publicUrl(path), bytes: webp.length });
});

/**
 * 이전 회차 텍스트 불러오기 (v5 §5-3).
 * 텍스트만 복사한다. 이미지는 회차마다 새로 올린다.
 * 텍스트는 발전하는 것이고 이미지는 교체되는 것이라 성격이 다르다.
 */
r.post('/submission/carry-over', async (req, res) => {
  const round = await currentRound();
  if (round === 1) return res.status(400).json({ error: '불러올 이전 회차가 없습니다.' });

  const chk = await editable(req.user!.id, round);
  if (!chk.ok) return res.status(403).json({ error: chk.error });

  const prev = await one<{ id: number }>(
    'SELECT id FROM submission WHERE student_id = $1 AND round = $2',
    [req.user!.id, round - 1]
  );
  if (!prev) return res.status(404).json({ error: `${round - 1}차 제출 내용이 없습니다.` });

  const carried = await tx(async (c) => {
    await c.query(`
      UPDATE submission dst SET
        source_title = src.source_title,
        source_author = src.source_author,
        source_synopsis = src.source_synopsis,
        updated_at = now()
      FROM submission src WHERE dst.id = $1 AND src.id = $2
    `, [chk.sub.id, prev.id]);

    const rows = await c.query(`
      INSERT INTO artwork (submission_id, seq, title, field, overview,
                           keyword1, keyword2, keyword3, keyword4, keyword5,
                           content, size_w, size_h, size_d, material)
      SELECT $1, a.seq, a.title, a.field, a.overview,
             a.keyword1, a.keyword2, a.keyword3, a.keyword4, a.keyword5,
             a.content, a.size_w, a.size_h, a.size_d, a.material
      FROM artwork a WHERE a.submission_id = $2
      ON CONFLICT (submission_id, seq) DO UPDATE SET
        title=EXCLUDED.title, field=EXCLUDED.field, overview=EXCLUDED.overview,
        keyword1=EXCLUDED.keyword1, keyword2=EXCLUDED.keyword2, keyword3=EXCLUDED.keyword3,
        keyword4=EXCLUDED.keyword4, keyword5=EXCLUDED.keyword5,
        content=EXCLUDED.content, size_w=EXCLUDED.size_w, size_h=EXCLUDED.size_h,
        size_d=EXCLUDED.size_d, material=EXCLUDED.material
      RETURNING seq
    `, [chk.sub.id, prev.id]);
    return rows.rowCount ?? 0;
  });

  res.json({ ok: true, from: round - 1, carriedArtworks: carried, imagesCarried: false });
});

/** 제출 확정. 필수 항목만 막고 나머지는 알리기만 한다 (v5 §5-2, §5-3, §5-5). */
r.post('/submission/submit', async (req, res) => {
  const round = await currentRound();
  const chk = await editable(req.user!.id, round);
  if (!chk.ok) return res.status(403).json({ error: chk.error });

  const sub = await one<any>(`
    SELECT s.source_title, s.source_author,
           a.title, a.field, a.content, a.image_path
    FROM submission s
    LEFT JOIN artwork a ON a.submission_id = s.id AND a.seq = 1
    WHERE s.id = $1
  `, [chk.sub.id]);

  const missing: string[] = [];
  if (!sub?.source_title) missing.push('원작 텍스트명');
  if (!sub?.source_author) missing.push('작가명');
  if (!sub?.title) missing.push('작품1 작품명');
  if (!sub?.field) missing.push('작품1 작업분야');
  if (!sub?.content) missing.push('작품1 작업내용 및 목적');
  if (!sub?.image_path) missing.push('작품1 대표 이미지');
  if (missing.length) {
    return res.status(400).json({ error: '필수 항목이 비어 있습니다.', missing });
  }

  // 작업분야 중복은 알리기만 하고 막지 않는다. 불가피한 경우가 있다.
  const dup = await one<{ n: number }>(`
    SELECT count(*)::int AS n FROM (
      SELECT field FROM artwork WHERE submission_id = $1 AND field IS NOT NULL
      GROUP BY field HAVING count(*) > 1
    ) t
  `, [chk.sub.id]);

  await query(
    'UPDATE submission SET is_submitted = TRUE, submitted_at = now() WHERE id = $1',
    [chk.sub.id]
  );
  res.json({ ok: true, warnings: (dup?.n ?? 0) > 0 ? ['작업분야가 중복된 작품이 있습니다.'] : [] });
});

/** 제출 취소. 마감 전까지 횟수 제한 없다. */
r.post('/submission/unsubmit', async (req, res) => {
  const round = await currentRound();
  const chk = await editable(req.user!.id, round);
  if (!chk.ok) return res.status(403).json({ error: chk.error });

  await query(
    'UPDATE submission SET is_submitted = FALSE, submitted_at = NULL WHERE id = $1',
    [chk.sub.id]
  );
  res.json({ ok: true });
});

/**
 * 내 점수.
 *
 * 회차가 마감되면 곧바로 보인다. 관리자가 따로 여는 절차를 두지 않는다.
 * 마감 전에는 점수가 아직 다 들어오지 않았을 수 있어 보여주지 않는다.
 *
 * **심사위원별 점수는 어떤 경우에도 내려보내지 않는다.**
 * 누가 낮게 줬는지 학생이 추측하게 되고 심사위원이 부담을 느낀다.
 * 조회 자체에 심사위원 정보를 넣지 않아 화면에서 실수로 드러날 여지를 없앤다.
 *
 * 목적은 성적 통보가 아니라 다음 회차 준비다.
 * 그래서 작품별로 나눠 보여주고, 이전 회차가 있으면 증감을 함께 보여준다.
 */
r.get('/results', async (req, res) => {
  const rounds = await query<{ round: number; weight: string }>(
    'SELECT round, weight FROM round_state WHERE sealed_at IS NOT NULL ORDER BY round'
  );
  if (!rounds.length) return res.json({ rounds: [] });

  const rows = await query(`
    SELECT s.round,
           a.seq,
           a.title,
           a.is_present   AS "isPresent",
           v.avg_points   AS "score",
           sr.round_score AS "roundScore"
    FROM submission s
    LEFT JOIN artwork a ON a.submission_id = s.id
    LEFT JOIN v_artwork_score v ON v.artwork_id = a.id
    LEFT JOIN v_student_round sr ON sr.student_id = s.student_id AND sr.round = s.round
    WHERE s.student_id = $1 AND s.round = ANY($2::int[])
    ORDER BY s.round, a.seq
  `, [req.user!.id, rounds.map((r0) => r0.round)]);

  const byRound = new Map<number, any>();
  for (const r0 of rows as any[]) {
    if (!byRound.has(r0.round)) {
      byRound.set(r0.round, { round: r0.round, roundScore: Number(r0.roundScore ?? 0), works: [] });
    }
    if (!r0.seq) continue;
    byRound.get(r0.round).works.push({
      seq: r0.seq,
      title: r0.title,
      isPresent: r0.isPresent,
      // 미제출은 0점이 아니라 미제출이다. 심사위원이 0점을 준 것과 다르다.
      score: r0.isPresent ? Number(r0.score ?? 0) : null,
    });
  }

  const list = [...byRound.values()].sort((a, b) => a.round - b.round);

  // 이전 회차와의 증감. 작품을 고쳐서 다시 참여하는 것이 목적이라 변화가 보여야 한다.
  for (let i = 1; i < list.length; i++) {
    list[i].delta = Number((list[i].roundScore - list[i - 1].roundScore).toFixed(2));
    list[i].prevRound = list[i - 1].round;
  }

  /**
   * 가장 낮은 작품. 제출한 것 중에서만 고른다.
   * 미제출을 최저로 뽑으면 작품을 덜 낸 학생 전원에게 같은 안내가 나가 의미가 없다.
   */
  for (const r0 of list) {
    const present = r0.works.filter((w: any) => w.isPresent);
    r0.weakest = present.length > 1
      ? present.reduce((a: any, b: any) => (b.score < a.score ? b : a)).seq
      : null;
  }

  res.json({ rounds: list });
});

export default r;
