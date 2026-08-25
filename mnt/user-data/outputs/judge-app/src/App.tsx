import { useCallback, useEffect, useState } from 'react';
import {
  Bundle, LocalScore, STORE_META,
  get, put, loadBundle, loadScores, pendingScores, scoreKey,
} from './lib/store';
import { fetchBundle, getJudge, getToken, login, startJudging, sync, isOnline } from './lib/api';
import JudgeList from './screens/JudgeList';
import ScoreScreen from './screens/ScoreScreen';

type View = 'login' | 'loading' | 'gate' | 'list' | 'score' | 'empty';

export default function App() {
  const [view, setView] = useState<View>('loading');
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [scores, setScores] = useState<Map<string, LocalScore>>(new Map());
  const [index, setIndex] = useState(0);
  const [pending, setPending] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshScores = useCallback(async (round: number) => {
    const rows = await loadScores(round);
    setScores(new Map(rows.map((r) => [scoreKey(r.round, r.artworkId), r])));
    setPending((await pendingScores()).length);
  }, []);

  /**
   * 부팅.
   * 기기에 저장된 자료가 있으면 그것으로 먼저 화면을 연다.
   * 서버 수신은 그다음이다. 지하에서 인터넷이 없어도 화면이 열려야 한다.
   */
  const boot = useCallback(async () => {
    const token = await getToken();
    const judge = await getJudge();
    if (!token || !judge) { setView('login'); return; }

    let b = await loadBundle(judge.round) ?? null;
    if (b) { setBundle(b); await refreshScores(b.round); }

    if (await isOnline()) {
      try {
        b = await fetchBundle();
        setBundle(b);
        await refreshScores(b.round);
      } catch (e: any) {
        if (e.status === 401) {
          // 세션이 끊겨도 기기의 점수는 그대로 둔다. 재로그인 후 올라간다.
          setNotice(e.message);
          setView('login');
          return;
        }
      }
    }

    if (!b) { setView('empty'); return; }

    const started = await get<string>(STORE_META, 'startedAt');
    setView(started ? 'list' : 'gate');
  }, [refreshScores]);

  useEffect(() => { boot(); }, [boot]);

  /** 연결이 돌아오면 바로 올린다. 심사위원이 아무것도 누르지 않아도 된다. */
  useEffect(() => {
    const push = async () => {
      setOnline(true);
      const r = await sync();
      if (r.sent) setNotice(`점수 ${r.sent}건을 보냈습니다.`);
      if (bundle) await refreshScores(bundle.round);
    };
    const drop = () => setOnline(false);
    window.addEventListener('online', push);
    window.addEventListener('offline', drop);
    const timer = setInterval(async () => {
      if (await isOnline()) push(); else drop();
    }, 60_000);
    return () => {
      window.removeEventListener('online', push);
      window.removeEventListener('offline', drop);
      clearInterval(timer);
    };
  }, [bundle, refreshScores]);

  async function onLogin(loginId: string, password: string) {
    setBusy(true);
    setNotice(null);
    try {
      await login(loginId, password);
      await boot();
    } catch (e: any) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function beginJudging() {
    const at = new Date().toISOString();
    await put(STORE_META, 'startedAt', at);
    setView('list');
    // 서버 기록은 연결이 있을 때만. 없으면 다음 동기화에 실려 간다.
    if (await isOnline()) startJudging(at).catch(() => {});
  }

  async function manualSync() {
    const r = await sync();
    setNotice(r.error ?? (r.sent ? `점수 ${r.sent}건을 보냈습니다.` : '보낼 점수가 없습니다.'));
    if (bundle) await refreshScores(bundle.round);
  }

  // ---------------------------------------------------------------

  if (view === 'loading') {
    return <div className="center"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;
  }

  if (view === 'login') {
    return <Login busy={busy} notice={notice} onSubmit={onLogin} />;
  }

  if (view === 'empty') {
    return (
      <div className="center">
        <div className="card">
          <h1>저장된 자료가 없습니다</h1>
          <p>인터넷이 되는 곳에서 이 화면을 한 번 열어 주세요. 자료가 자동으로 기기에 저장됩니다.</p>
          <button className="primary" onClick={boot}>다시 시도</button>
        </div>
      </div>
    );
  }

  if (!bundle) return null;

  if (view === 'gate') {
    return (
      <div className="shell">
        <header className="band-top">
          <div className="top-row">
            <div className="who"><strong>{bundle.round}차 심사</strong><span>{bundle.students.length}명</span></div>
          </div>
        </header>
        <main className="band-mid">
          <div className="gate">
            <h2>심사를 시작하면 채점할 수 있습니다</h2>
            <p>
              시작 전에도 학생 목록과 작품 정보는 볼 수 있습니다.<br />
              현장에 도착해 첫 부스 앞에서 누르세요.
            </p>
            <button className="primary" onClick={beginJudging}>심사 시작</button>
          </div>
          <div className="status-bar" style={{ marginTop: 24 }}>
            자료 {bundle.students.length}명 준비됨 · {new Date(bundle.fetchedAt).toLocaleString('ko-KR', {
              month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
            })} 기준
          </div>
        </main>
      </div>
    );
  }

  if (view === 'score') {
    return (
      <ScoreScreen
        bundle={bundle}
        index={index}
        scores={scores}
        onScored={() => refreshScores(bundle.round)}
        onMove={setIndex}
        onList={() => setView('list')}
      />
    );
  }

  return (
    <JudgeList
      bundle={bundle}
      scores={scores}
      pendingCount={pending}
      online={online}
      onSync={manualSync}
      onOpen={(i) => { setIndex(i); setView('score'); }}
    />
  );
}

function Login({ busy, notice, onSubmit }: {
  busy: boolean; notice: string | null; onSubmit: (a: string, b: string) => void;
}) {
  const [id, setId] = useState('');
  const [pw, setPw] = useState('');
  const standalone = window.matchMedia('(display-mode: standalone)').matches;

  return (
    <div className="center">
      <div className="card">
        <h1>졸업작품 심사</h1>
        <p>공간연출과</p>
        {notice && <div className="err">{notice}</div>}
        {!standalone && (
          <div className="status-bar" data-tone="warn" style={{ marginBottom: 20 }}>
            홈 화면에 추가하지 않으면 심사 당일 자료가 사라질 수 있습니다.
            브라우저 공유 메뉴에서 홈 화면에 추가해 주세요.
          </div>
        )}
        <label htmlFor="id">아이디</label>
        <input id="id" value={id} autoCapitalize="off" autoCorrect="off"
               onChange={(e) => setId(e.target.value)} />
        <label htmlFor="pw">비밀번호</label>
        <input id="pw" type="password" value={pw}
               onChange={(e) => setPw(e.target.value)}
               onKeyDown={(e) => e.key === 'Enter' && onSubmit(id, pw)} />
        <button className="primary" disabled={busy || !id || !pw} onClick={() => onSubmit(id, pw)}>
          {busy ? '확인 중' : '로그인'}
        </button>
      </div>
    </div>
  );
}
