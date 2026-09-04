import { useCallback, useEffect, useState } from 'react';
import {
  Bundle, LocalScore, STORE_META,
  get, put, loadBundle, loadScores, pendingScores, scoreKey,
  loadNominations, saveNomination, pendingNominations,
} from './lib/store';
import { fetchBundle, getJudge, getToken, login, logout, startJudging, sync, isOnline, unsentCount } from './lib/api';
import JudgeList from './screens/JudgeList';
import ScoreScreen from './screens/ScoreScreen';

type View = 'login' | 'loading' | 'gate' | 'list' | 'score' | 'empty';

/** 심사 시작 시각의 저장 키. 심사위원과 회차를 함께 묶는다. */
export const startedKey = (judgeId: number, round: number) => `startedAt:${judgeId}:${round}`;

export default function App() {
  const [view, setView] = useState<View>('loading');
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [scores, setScores] = useState<Map<string, LocalScore>>(new Map());
  const [index, setIndex] = useState(0);
  const [pending, setPending] = useState(0);
  const [noms, setNoms] = useState<Set<number>>(new Set());
  const [online, setOnline] = useState(navigator.onLine);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [judgeId, setJudgeId] = useState<number | null>(null);
  const [judgeName, setJudgeName] = useState('');

  const refreshScores = useCallback(async (jid: number, round: number) => {
    const rows = await loadScores(jid, round);
    setScores(new Map(rows.map((r) => [scoreKey(r.judgeId, r.round, r.artworkId), r])));
    const n = await loadNominations(jid, round);
    setNoms(new Set(n.filter((x) => x.nominated).map((x) => x.studentId)));
    setPending((await pendingScores(jid)).length + (await pendingNominations(jid)).length);
  }, []);

  /** 우수작 후보를 켜고 끈다. 점수와 같은 방식으로 기기에 먼저 쌓인다. */
  async function toggleNominate(studentId: number, on: boolean) {
    if (!judgeId || !bundle) return;
    await saveNomination({
      judgeId, studentId, round: bundle.round,
      nominated: on,
      savedAt: new Date().toISOString(),
      uploaded: false,
    });
    await refreshScores(judgeId, bundle.round);
  }

  /**
   * 부팅.
   * 기기에 저장된 자료가 있으면 그것으로 먼저 화면을 연다.
   * 서버 수신은 그다음이다. 지하에서 인터넷이 없어도 화면이 열려야 한다.
   */
  const boot = useCallback(async () => {
    const token = await getToken();
    const judge = await getJudge();
    if (!token || !judge) { setView('login'); return; }
    setJudgeId(judge.id);
    setJudgeName(judge.name);

    let b = await loadBundle(judge.round) ?? null;
    if (b) { setBundle(b); await refreshScores(judge.id, b.round); }

    if (await isOnline()) {
      try {
        b = await fetchBundle();
        setBundle(b);
        await refreshScores(judge.id, b.round);
      } catch (e: any) {
        if (e.status === 401) {
          // 세션이 끊겨도 기기의 점수는 그대로 둔다. 재로그인 후 올라간다.
          setNotice(e.message);
          setView('login');
          return;
        }
        /**
         * 그 밖의 실패는 삼키지 않는다.
         *
         * 전에는 어떤 오류든 조용히 넘어가 '저장된 자료가 없습니다'만 떴다.
         * 서버가 답을 못 준 것인지, 정말 자료가 없는 것인지 구별할 수 없어
         * 현장에서 원인을 짚을 방법이 사라진다.
         * 기기에 자료가 있으면 그것으로 계속 쓰되, 무슨 일이 있었는지는 알린다.
         */
        setNotice(b
          ? `자료를 새로 받지 못했습니다. 기기에 저장된 자료로 진행합니다. (${e.message})`
          : e.message);
      }
    }

    if (!b) { setView('empty'); return; }

    /**
     * 심사 시작 기록은 심사위원별·회차별이다.
     *
     * 기기에 하나만 두면 1차에서 한 번 누른 것이 2·3차까지 따라와
     * 시작 화면이 아예 뜨지 않고 곧바로 채점으로 들어간다.
     * 태블릿을 나눠 쓰면 남이 누른 것이 내 기록이 되기도 한다.
     */
    let started = await get<string>(STORE_META, startedKey(judge.id, judge.round));

    // 서버에도 같은 기록이 있다. 기기를 바꾸거나 앱을 지웠다 깔아도 이어지게 한다.
    if (!started && b.judgingStartedAt) {
      started = b.judgingStartedAt;
      await put(STORE_META, startedKey(judge.id, judge.round), started);
    }
    setView(started ? 'list' : 'gate');
  }, [refreshScores]);

  useEffect(() => { boot(); }, [boot]);

  /** 연결이 돌아오면 바로 올린다. 심사위원이 아무것도 누르지 않아도 된다. */
  useEffect(() => {
    const push = async () => {
      setOnline(true);
      const r = await sync();
      if (r.sent) setNotice(`점수 ${r.sent}건을 보냈습니다.`);
      if (bundle && judgeId) await refreshScores(judgeId, bundle.round);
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
  }, [bundle, judgeId, refreshScores]);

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
    await put(STORE_META, startedKey(judgeId!, bundle!.round), at);
    setView('list');
    // 서버 기록은 연결이 있을 때만. 없으면 다음 동기화에 실려 간다.
    if (await isOnline()) startJudging(at).catch(() => {});
  }

  /**
   * 로그아웃.
   *
   * 지우는 것은 로그인 정보뿐이다. 점수와 자료는 기기에 남는다.
   * 점수는 심사위원별로 따로 저장되므로 다시 로그인하면 본인 것만 되살아난다.
   * 태블릿 한 대를 여러 심사위원이 번갈아 써도 섞이지 않는다.
   *
   * 다만 아직 서버에 못 올린 점수가 있으면 먼저 알린다.
   * 그 상태로 기기를 넘기면 다음 사람이 인터넷에 연결해도
   * 앞사람 점수는 올라가지 않는다. 본인이 다시 로그인해야 한다.
   */
  async function doLogout() {
    const left = await unsentCount();
    if (left > 0) {
      const go = confirm(
        `아직 서버에 올라가지 않은 점수 ${left}건이 있습니다.\n\n` +
        `점수는 기기에 그대로 남고 다시 로그인하면 전송됩니다.\n` +
        `지금 로그아웃할까요?`
      );
      if (!go) return;
    }
    await logout();
    setBundle(null);
    setScores(new Map());
    setJudgeId(null);
    setJudgeName('');
    setNotice(null);
    setView('login');
  }

  async function manualSync() {
    const r = await sync();
    setNotice(r.error ?? (r.sent ? `점수 ${r.sent}건을 보냈습니다.` : '보낼 점수가 없습니다.'));
    if (bundle && judgeId) await refreshScores(judgeId, bundle.round);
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
          <h1>자료를 불러오지 못했습니다</h1>
          {notice
            ? <>
                <p>서버가 다음과 같이 응답했습니다.</p>
                <div className="err" style={{ marginBottom: 20 }}>{notice}</div>
                <p>이 문구를 관리자에게 알려 주세요.</p>
              </>
            : <p>인터넷이 되는 곳에서 이 화면을 한 번 열어 주세요. 자료가 자동으로 기기에 저장됩니다.</p>}
          <button className="primary" onClick={boot}>다시 시도</button>
          <button
            onClick={doLogout}
            style={{ display: 'block', width: '100%', marginTop: 12, padding: 10,
                     color: 'var(--muted)', fontSize: 13 }}>
            다른 계정으로 로그인
          </button>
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
            <div className="who"><strong>{bundle.round}차 심사</strong><span>{judgeName}</span></div>
            <button className="icon-btn" onClick={doLogout}>로그아웃</button>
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
        judgeId={judgeId!}
        nominated={noms.has(bundle.students[index].studentId)}
        nominateCount={noms.size}
        onNominate={toggleNominate}
        onScored={() => refreshScores(judgeId!, bundle.round)}
        onMove={setIndex}
        onList={() => setView('list')}
      />
    );
  }

  return (
    <JudgeList
      bundle={bundle}
      judgeId={judgeId!}
      judgeName={judgeName}
      scores={scores}
      noms={noms}
      pendingCount={pending}
      online={online}
      onSync={manualSync}
      onLogout={doLogout}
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
