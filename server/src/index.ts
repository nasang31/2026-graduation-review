import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { pool, currentRound } from './db';
import authRoutes from './routes/auth.routes';
import studentRoutes from './routes/student.routes';
import judgeRoutes from './routes/judge.routes';
import adminRoutes from './routes/admin.routes';

dotenv.config();

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(',') ?? true }));
app.use(express.json({ limit: '2mb' }));

/**
 * 태블릿이 인터넷에 연결됐는지 확인할 때 때리는 주소.
 * DB까지 확인해야 의미가 있다. 서버만 살아 있고 DB가 죽어 있으면
 * 클라이언트가 온라인으로 착각해 점수를 보내고 실패한다.
 */
/**
 * 상태 확인.
 *
 * 배포 점검이 이 주소를 부른다. 그래서 **DB가 죽어도 200을 돌려준다.**
 *
 * DB 실패를 배포 실패로 만들면 안 된다.
 * 데이터베이스가 잠깐 흔들렸다는 이유로 서버가 통째로 내려가고,
 * 그때 심사위원 태블릿이 점수를 보내면 받을 곳이 없어진다.
 * 서버는 살아 있어야 하고, DB 상태는 응답 안에 적어 알린다.
 *
 * 태블릿도 이 주소로 연결을 확인한다. ok가 false면 전송을 미루고 기기에 쌓아 둔다.
 */
app.get('/api/health', async (_req, res) => {
  const started = Date.now();
  try {
    const round = await currentRound();
    res.json({ ok: true, round, ms: Date.now() - started, serverTime: new Date().toISOString() });
  } catch (e: any) {
    console.error('[health] db 확인 실패', e.message);
    res.json({
      ok: false,
      db: e.message ?? 'unknown',
      ms: Date.now() - started,
      serverTime: new Date().toISOString(),
    });
  }
});

/** 서버 자체가 떠 있는지만 본다. DB를 건드리지 않는다. */
app.get('/api/ping', (_req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/judge', judgeRoutes);
app.use('/api/admin', adminRoutes);

/**
 * 화면 셋을 같은 서버에서 내보낸다.
 *
 * 따로 배포하면 URL이 셋이고 CORS 설정이 붙고
 * 무료 플랜에서는 서비스마다 따로 잠든다.
 * 심사 당일 아침에 세 주소가 다 깨어 있어야 하는 상황을 만들지 않는다.
 *
 *   /judge   심사위원 (PWA)
 *   /submit  학생
 *   /admin   관리자
 */
const PUBLIC = path.resolve(__dirname, '../public');

for (const [route, dir] of [['/judge', 'judge'], ['/submit', 'student'], ['/admin', 'admin']] as const) {
  const root = path.join(PUBLIC, dir);
  if (!fs.existsSync(root)) continue;

  app.use(route, express.static(root, {
    // 해시가 붙은 자산은 오래 캐시하고 index.html은 매번 새로 받는다.
    // index.html이 캐시되면 배포해도 사용자가 옛 화면을 계속 본다.
    setHeaders: (res, file) => {
      if (file.endsWith('index.html') || file.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (file.includes('/assets/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));

  // SPA 폴백. 새로고침해도 화면이 뜨게 한다.
  app.get(`${route}/*`, (_req, res) => res.sendFile(path.join(root, 'index.html')));
  app.get(route, (_req, res) => res.sendFile(path.join(root, 'index.html')));
}

// 루트로 들어오면 어디로 갈지 고르게 한다.
app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>졸업작품 심사</title>
<style>
 body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fbfaf7;color:#1d2025;
  font-family:'Pretendard',-apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif}
 .box{width:100%;max-width:320px;padding:24px}
 h1{font-size:17px;font-weight:600;margin:0 0 20px}
 a{display:block;padding:14px 16px;margin-bottom:8px;background:#fff;color:inherit;
  border:1px solid #e4e1da;border-radius:8px;text-decoration:none;font-size:14px}
 a b{display:block;font-weight:600;margin-bottom:2px}
 a span{color:#6e7378;font-size:13px}
</style></head><body><div class="box">
<h1>공간연출과 졸업작품 심사</h1>
<a href="/submit"><b>학생 제출</b><span>노트북에서 작품 정보를 올립니다</span></a>
<a href="/judge"><b>심사위원</b><span>태블릿 홈 화면에 추가해 사용합니다</span></a>
<a href="/admin"><b>관리</b><span>회차 운영과 점수 관리</span></a>
</div></body></html>`);
});

app.use((_req, res) => res.status(404).json({ error: '요청한 주소를 찾을 수 없습니다.' }));

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[error]', err);

  // 데이터베이스가 규칙 위반을 알린 경우(P0001)는 사람이 읽을 수 있는 문장이다.
  // 그대로 전달해야 관리자가 무엇이 잘못됐는지 안다.
  if (err?.code === 'P0001' && err?.message) {
    return res.status(400).json({ error: err.message });
  }
  if (err?.code === '23505') {
    return res.status(409).json({ error: '이미 등록된 값입니다.' });
  }
  if (err?.code === '23503') {
    return res.status(400).json({ error: '연결된 자료를 찾을 수 없습니다.' });
  }

  /**
   * 데이터베이스에 표나 열이 없을 때(42P01·42703)는 원인을 그대로 알린다.
   *
   * 배포는 됐는데 마이그레이션을 실행하지 않으면 이 오류가 난다.
   * '서버에서 문제가 발생했습니다'로만 뜨면 현장에서 원인을 짚을 방법이 없다.
   * 무엇이 없는지 말해주면 SQL 한 번으로 끝나는 일이다.
   */
  if (err?.code === '42P01' || err?.code === '42703') {
    return res.status(500).json({
      error: '데이터베이스 준비가 끝나지 않았습니다. 관리자에게 알려 주세요.',
      detail: err.message,
      hint: 'Supabase에서 03·04·05 마이그레이션 SQL을 실행했는지 확인하세요.',
    });
  }

  res.status(500).json({ error: '서버에서 문제가 발생했습니다.' });
});

/**
 * 마지막 안전망.
 *
 * 어디선가 처리하지 못한 오류가 새어 나오면 Node는 프로세스를 그냥 끝낸다.
 * 관리자가 잘못된 값을 한 번 넣었다는 이유로 심사위원 전원의 서버가 멈춘다.
 * 실제로 그렇게 죽는 것을 확인했다.
 *
 * 여기서 잡아 로그만 남기고 계속 살려 둔다.
 * 잘못된 요청 하나가 전체를 멈추게 두지 않는다.
 */
process.on('uncaughtException', (err) => {
  console.error('[치명] 처리되지 않은 오류 —', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[치명] 처리되지 않은 거부 —', reason);
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`[server] listening on ${port}`);

  // 시작 직후 한 번 확인해 로그에 남긴다.
  // 배포가 끝난 뒤에야 문제를 발견하는 것보다 여기서 보이는 편이 낫다.
  pool.query('SELECT 1')
    .then(() => console.log('[db] 연결 확인'))
    .catch((e) => console.error('[db] 연결 실패 —', e.message,
      '\n     DATABASE_URL을 확인하세요. Render 무료 플랜은 IPv4만 쓰므로',
      '\n     Supabase의 Session pooler 주소여야 합니다.'));
});

export default app;
