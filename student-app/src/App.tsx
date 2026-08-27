import { useEffect, useState } from 'react';
import { changePassword, clearToken, fetchSubmission, getToken, login } from './lib/api';
import SubmitForm from './screens/SubmitForm';

type View = 'loading' | 'login' | 'password' | 'form';

export default function App() {
  const [view, setView] = useState<View>('loading');
  const [name, setName] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      if (!getToken()) { setView('login'); return; }
      try {
        await fetchSubmission();
        setView('form');
      } catch {
        clearToken();
        setView('login');
      }
    })();
  }, []);

  return (
    <>
      {/* 좁은 화면 안내. 사진 업로드와 긴 글 입력이 필요해 노트북을 전제로 만든다 */}
      <div className="center desktop-only">
        <div className="card">
          <h1>노트북에서 열어 주세요</h1>
          <p style={{ margin: 0 }}>
            사진을 올리고 긴 글을 쓰는 화면이라 휴대폰에서는 제대로 작성하기 어렵습니다.
            노트북이나 데스크탑에서 같은 주소로 접속해 주세요.
          </p>
        </div>
      </div>

      <div className="app-body">
        {view === 'loading' && (
          <div className="center"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>
        )}

        {view === 'login' && (
          <Login
            notice={notice}
            onDone={(r) => {
              setName(r.name);
              setNotice(null);
              setView(r.mustChangePassword ? 'password' : 'form');
            }}
            onError={setNotice}
          />
        )}

        {view === 'password' && (
          <PasswordSetup
            notice={notice}
            onDone={() => { setNotice(null); setView('form'); }}
            onSkip={() => { setNotice(null); setView('form'); }}
            onError={setNotice}
          />
        )}

        {view === 'form' && (
          <SubmitForm name={name} onLogout={() => { clearToken(); setView('login'); }} />
        )}
      </div>
    </>
  );
}

function Login({ notice, onDone, onError }: {
  notice: string | null;
  onDone: (r: { name: string; mustChangePassword: boolean }) => void;
  onError: (m: string) => void;
}) {
  const [no, setNo] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    try { onDone(await login(no.trim(), pw)); }
    catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="center">
      <div className="card">
        <h1>졸업작품 제출</h1>
        <p>공간연출과</p>
        {notice && <div className="err">{notice}</div>}
        <label htmlFor="no">학번</label>
        <input id="no" type="text" inputMode="numeric" autoComplete="username"
               value={no} onChange={(e) => setNo(e.target.value)} />
        <label htmlFor="pw">비밀번호</label>
        <input id="pw" type="password" autoComplete="current-password"
               value={pw} onChange={(e) => setPw(e.target.value)}
               onKeyDown={(e) => e.key === 'Enter' && go()} />
        <button className="primary" disabled={busy || !no || !pw} onClick={go}>
          {busy ? '확인 중' : '로그인'}
        </button>
        <p style={{ margin: '16px 0 0', fontSize: 13, color: 'var(--faint)' }}>
          처음이라면 학번을 비밀번호로 입력하세요.
        </p>
      </div>
    </div>
  );
}

/**
 * 최초 로그인 시 비밀번호 변경을 권한다. 막지는 않는다.
 *
 * 학번은 학과 안에서 사실상 공개된 값이라 바꾸는 편이 안전하다.
 * 다만 제출 마감을 앞두고 급히 들어온 학생을 여기서 세우면
 * 비밀번호를 새로 정하고 외우는 일이 제출보다 앞서게 된다.
 * 위험을 알리고 선택은 학생에게 맡긴다.
 */
function PasswordSetup({ notice, onDone, onSkip, onError }: {
  notice: string | null; onDone: () => void; onSkip: () => void; onError: (m: string) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);

  const mismatch = again.length > 0 && next !== again;
  const ok = current && next.length >= 6 && next === again;

  async function go() {
    setBusy(true);
    try { await changePassword(current, next); onDone(); }
    catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="center">
      <div className="card">
        <h1>비밀번호를 바꾸시겠습니까</h1>
        <p>지금 비밀번호는 학번입니다. 그대로 두면 다른 사람이 내 제출물을 열어 고칠 수 있습니다.</p>
        {notice && <div className="err">{notice}</div>}

        <label htmlFor="cur">지금 비밀번호</label>
        <input id="cur" type="password" placeholder="학번" value={current}
               onChange={(e) => setCurrent(e.target.value)} />

        <label htmlFor="new">새 비밀번호</label>
        <input id="new" type="password" autoComplete="new-password" value={next}
               onChange={(e) => setNext(e.target.value)} />

        <label htmlFor="again">새 비밀번호 확인</label>
        <input id="again" type="password" autoComplete="new-password" value={again}
               onChange={(e) => setAgain(e.target.value)}
               onKeyDown={(e) => e.key === 'Enter' && ok && go()} />

        {mismatch && <div className="err">두 번 입력한 비밀번호가 다릅니다.</div>}
        {next.length > 0 && next.length < 6 && <div className="err">6자 이상으로 정해 주세요.</div>}

        <button className="primary" disabled={busy || !ok} onClick={go}>
          {busy ? '바꾸는 중' : '바꾸고 시작하기'}
        </button>

        <button
          onClick={onSkip}
          style={{
            display: 'block', width: '100%', marginTop: 12, padding: 10,
            color: 'var(--muted)', fontSize: 13, textDecoration: 'underline',
          }}>
          나중에 하기
        </button>
        <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--faint)', textAlign: 'center' }}>
          로그인할 때마다 다시 물어봅니다.
        </p>
      </div>
    </div>
  );
}
