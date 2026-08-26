import { useEffect, useState } from 'react';
import * as api from './lib/api';
import Operations from './tabs/Operations';
import Scores from './tabs/Scores';
import Order from './tabs/Order';
import Nominations from './tabs/Nominations';
import { Judges, Results, Students } from './tabs/Rest';

type Tab = 'ops' | 'students' | 'order' | 'judges' | 'scores' | 'noms' | 'results';

const TABS: [Tab, string][] = [
  ['ops', '심사 운영'],
  ['students', '학생'],
  ['order', '심사 순서'],
  ['judges', '심사위원'],
  ['scores', '점수'],
  ['noms', '우수작 후보'],
  ['results', '결과'],
];

export default function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [tab, setTab] = useState<Tab>('ops');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!api.getToken()) { setAuthed(false); return; }
    api.getState().then(() => setAuthed(true)).catch(() => { api.clearToken(); setAuthed(false); });
  }, []);

  /** 오류는 상단에 한 줄로 띄우고 다음 조작에서 지운다. 창을 띄워 흐름을 끊지 않는다. */
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  if (authed === null) return <div className="center"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  return (
    <>
      <div className="top">
        <div className="bar">
          <h1>졸업작품 심사 관리</h1>
          <span className="spacer" />
          <button className="mini" onClick={() => { api.clearToken(); setAuthed(false); }}>로그아웃</button>
        </div>
        <div className="tabs" role="tablist">
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
      </div>

      {error && (
        <div style={{ padding: '10px 28px 0' }}>
          <div className="note" data-tone="bad" style={{ margin: 0 }}>{error}</div>
        </div>
      )}

      {tab === 'ops' && <Operations onError={setError} />}
      {tab === 'students' && <Students onError={setError} />}
      {tab === 'order' && <Order onError={setError} />}
      {tab === 'judges' && <Judges onError={setError} />}
      {tab === 'scores' && <Scores onError={setError} />}
      {tab === 'noms' && <Nominations onError={setError} />}
      {tab === 'results' && <Results onError={setError} />}
    </>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    try { await api.login(pw); onDone(); }
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="center">
      <div className="card">
        <h1>심사 관리</h1>
        {err && <div className="err">{err}</div>}
        <label className="lab">비밀번호</label>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)}
               onKeyDown={(e) => e.key === 'Enter' && go()} />
        <button className="mini hot" disabled={busy || !pw} onClick={go}>
          {busy ? '확인 중' : '로그인'}
        </button>
      </div>
    </div>
  );
}
