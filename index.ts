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
app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, round: await currentRound(), serverTime: new Date().toISOString() });
  } catch {
    res.status(503).json({ ok: false });
  }
});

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
  res.status(500).json({ error: '서버에서 문제가 발생했습니다.' });
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => console.log(`[server] listening on ${port}`));

export default app;
