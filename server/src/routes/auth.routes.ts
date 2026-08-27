import { safeRouter } from '../safe';
import { z } from 'zod';
import { one, query, currentRound } from '../db';
import { sign, hash, verify, auth, checkAdmin } from '../auth';

const r = safeRouter();

/**
 * 학생 로그인. ID와 초기 비밀번호가 모두 학번이다.
 * pw_changed가 false면 클라이언트는 곧바로 변경 화면을 띄운다 (v5 §3).
 * 학번은 학과 안에서 사실상 공개된 값이라 초기값을 두고 넘어갈 수 없다.
 */
r.post('/login/student', async (req, res) => {
  const body = z.object({ studentNo: z.string(), password: z.string() }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '학번과 비밀번호를 입력해 주세요.' });

  const s = await one<{ id: number; name: string; pw_hash: string; pw_changed: boolean }>(
    'SELECT id, name, pw_hash, pw_changed FROM student WHERE student_no = $1',
    [body.data.studentNo]
  );

  /**
   * 비밀번호가 아예 준비되지 않은 경우를 따로 알린다.
   *
   * 명단을 데이터베이스에 직접 넣으면 비밀번호 자리에 자리표시자가 남는다.
   * 그 상태에서 '학번 또는 비밀번호가 올바르지 않습니다'라고 하면
   * 학생은 자기가 잘못 친 줄 알고 몇 번이고 다시 시도한다.
   * 학생 잘못이 아니라는 것과 누구에게 말해야 하는지를 알려준다.
   */
  if (s && !/^\$2[aby]?\$/.test(s.pw_hash)) {
    return res.status(409).json({
      error: '계정이 아직 준비되지 않았습니다. 학과 사무실에 문의해 주세요.',
      code: 'PASSWORD_NOT_SET',
    });
  }

  if (!s || !(await verify(body.data.password, s.pw_hash))) {
    return res.status(401).json({ error: '학번 또는 비밀번호가 올바르지 않습니다.' });
  }

  res.json({
    token: sign({ role: 'student', id: s.id, name: s.name }),
    name: s.name,
    mustChangePassword: !s.pw_changed,
    round: await currentRound(),
  });
});

/**
 * 심사위원 로그인. 발급 시점의 차수를 토큰에 넣는다.
 * 차수가 바뀌면 requireCurrentRound가 걸러낸다.
 */
r.post('/login/judge', async (req, res) => {
  const body = z.object({ loginId: z.string(), password: z.string() }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: 'ID와 비밀번호를 입력해 주세요.' });

  const j = await one<{ id: number; name: string; pw_hash: string }>(
    'SELECT id, name, pw_hash FROM judge WHERE login_id = $1',
    [body.data.loginId]
  );
  if (!j || !(await verify(body.data.password, j.pw_hash))) {
    return res.status(401).json({ error: 'ID 또는 비밀번호가 올바르지 않습니다.' });
  }

  const round = await currentRound();
  const belongs = await one('SELECT 1 FROM judge_round WHERE judge_id = $1 AND round = $2', [j.id, round]);
  if (!belongs) {
    return res.status(403).json({ error: `${round}차 심사 참여자로 등록되어 있지 않습니다. 관리자에게 문의해 주세요.` });
  }

  await query(
    `INSERT INTO judge_session (judge_id, round) VALUES ($1, $2)
     ON CONFLICT (judge_id, round) DO NOTHING`,
    [j.id, round]
  );

  // id를 함께 내려준다. 기기에 저장하는 점수를 심사위원별로 나누는 데 쓴다.
  // 태블릿 한 대를 여러 심사위원이 번갈아 쓰는 상황이 실제로 생긴다.
  res.json({ token: sign({ role: 'judge', id: j.id, name: j.name, round }), id: j.id, name: j.name, round });
});

r.post('/login/admin', async (req, res) => {
  const body = z.object({ password: z.string() }).safeParse(req.body);
  if (!body.success) return res.status(400).json({ error: '비밀번호를 입력해 주세요.' });
  if (!(await checkAdmin(body.data.password))) {
    return res.status(401).json({ error: '비밀번호가 올바르지 않습니다.' });
  }
  res.json({ token: sign({ role: 'admin', id: 0, name: '관리자' }), round: await currentRound() });
});

/** 학생 비밀번호 변경. 최초 로그인 직후 강제로 거치는 경로다. */
r.post('/password', auth('student'), async (req, res) => {
  const body = z.object({
    current: z.string(),
    next: z.string().min(6, '비밀번호는 6자 이상이어야 합니다.'),
  }).safeParse(req.body);
  if (!body.success) {
    return res.status(400).json({ error: body.error.issues[0].message });
  }

  const s = await one<{ pw_hash: string; student_no: string }>(
    'SELECT pw_hash, student_no FROM student WHERE id = $1',
    [req.user!.id]
  );
  if (!s || !(await verify(body.data.current, s.pw_hash))) {
    return res.status(401).json({ error: '현재 비밀번호가 올바르지 않습니다.' });
  }
  if (body.data.next === s.student_no) {
    return res.status(400).json({ error: '학번과 다른 비밀번호를 사용해 주세요.' });
  }

  await query('UPDATE student SET pw_hash = $1, pw_changed = TRUE WHERE id = $2', [
    await hash(body.data.next),
    req.user!.id,
  ]);
  res.json({ ok: true });
});

export default r;
