import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';

const when = (s: string | null) =>
  s ? new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

type Ask =
  | { kind: 'closed'; names: string[] }
  | { kind: 'blocked'; pending: { name: string; missing: number }[] }
  | { kind: 'unseal' }
  | { kind: 'switch'; to: number }
  | { kind: 'reset' };

export default function Operations({ onError }: { onError: (m: string) => void }) {
  const [state, setState] = useState<{ currentRound: number; rounds: api.RoundState[] } | null>(null);
  const [view, setView] = useState(1);
  const [prog, setProg] = useState<api.Progress | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [reason, setReason] = useState('');
  const [canReset, setCanReset] = useState(false);
  const [confirmWord, setConfirmWord] = useState('');
  const [keepSubs, setKeepSubs] = useState(false);

  const load = useCallback(async (round?: number) => {
    const s = await api.getState();
    setState(s);
    const r = round ?? s.currentRound;
    setView(r);
    setProg(await api.getProgress(r));
  }, []);

  useEffect(() => { load().catch((e) => onError(e.message)); }, [load, onError]);
  useEffect(() => { api.resetStatus().then((r) => setCanReset(r.enabled)).catch(() => {}); }, []);

  // 앞뒤 공백을 무시한다. 복사해 붙여넣으면 공백이 딸려오는 일이 흔하다.
  const confirmOk = confirmWord.trim() === '초기화';

  const rs = state?.rounds.find((r) => r.round === view);
  const isCurrent = state?.currentRound === view;

  async function run(fn: () => Promise<any>, after?: (r: any) => void) {
    try { const r = await fn(); after?.(r); await load(view); }
    catch (e: any) { onError(e.message); }
  }

  /**
   * 회차 마감. 미수신이 남아 있으면 서버가 409로 막고 누가 몇 건인지 알려준다.
   * 그 목록을 그대로 띄우고 강제 마감 경로를 연다.
   * 기기 고장이나 분실로 점수가 끝내 오지 않으면 회차가 영영 닫히지 않기 때문이다.
   */
  async function trySeal() {
    try {
      await api.seal(view, {});
      await load(view);
    } catch (e: any) {
      if (e.body?.pending) { setReason(''); setAsk({ kind: 'blocked', pending: e.body.pending }); }
      else onError(e.message);
    }
  }

  if (!state || !rs) return <div className="page"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;

  /**
   * 네 단계 중 지금 어디인가.
   * 지나온 단계는 초록, 지금 눌러야 할 단계는 놋쇠, 아직인 단계는 흐리게.
   * 상태 표시와 버튼을 따로 두지 않는다. 레일 자체가 조작 영역이다.
   */
  const stage = rs.sealed_at ? 4 : rs.judging_ended_at ? 3 : rs.judging_opened_at ? 2 : rs.submission_closed_at ? 1 : 0;
  const st = (i: number) => (stage > i ? 'done' : stage === i ? 'now' : 'wait');

  return (
    <div className="page">
      <h2>심사 운영</h2>
      <p className="sub">
        현재 열려 있는 차수는 <b>{state.currentRound}차</b>입니다. 심사위원과 학생 화면은 이 차수로 열립니다.
      </p>

      <div className="roundpick" style={{ marginBottom: 16 }}>
        {[1, 2, 3].map((n) => (
          <button key={n} aria-pressed={view === n} onClick={() => load(n)}>
            {n}차{state.currentRound === n && ' · 열림'}
          </button>
        ))}
      </div>

      <div className="rail">
        <div className="step" data-state={st(0)}>
          <span className="name">제출 마감</span>
          <span className="when">{when(rs.submission_closed_at) || '심사 전날 18시'}</span>
          <span className="act">
            {rs.submission_closed_at
              ? <button className="mini" disabled={!!rs.judging_opened_at}
                        onClick={() => run(() => api.reopenSubmission(view))}>되돌리기</button>
              : <button className="mini hot" disabled={!isCurrent}
                        onClick={() => run(() => api.closeSubmission(view),
                          (r) => setAsk({ kind: 'closed', names: r.notSubmitted }))}>제출 마감</button>}
          </span>
        </div>

        <div className="step" data-state={st(1)}>
          <span className="name">심사일 개시</span>
          <span className="when">{when(rs.judging_opened_at) || '기록용. 채점은 심사위원이 각자 시작'}</span>
          <span className="act">
            <button className="mini hot" disabled={!rs.submission_closed_at || !!rs.judging_opened_at || !isCurrent}
                    onClick={() => run(() => api.openJudging(view))}>개시</button>
          </span>
        </div>

        <div className="step" data-state={st(2)}>
          <span className="name">심사 종료</span>
          <span className="when">{when(rs.judging_ended_at) || '점수 수집은 계속 열립니다'}</span>
          <span className="act">
            <button className="mini hot" disabled={!rs.judging_opened_at || !!rs.judging_ended_at || !isCurrent}
                    onClick={() => run(() => api.endJudging(view))}>종료</button>
          </span>
        </div>

        <div className="step" data-state={st(3)}>
          <span className="name">회차 마감</span>
          <span className="when">{when(rs.sealed_at) || '전원 수신 확인 후'}</span>
          <span className="act">
            {rs.sealed_at
              ? <button className="mini warn" onClick={() => { setReason(''); setAsk({ kind: 'unseal' }); }}>
                  마감 해제
                </button>
              : <button className="mini hot" disabled={!rs.judging_ended_at || !isCurrent}
                        onClick={trySeal}>마감</button>}
          </span>
        </div>
      </div>

      {rs.force_sealed && (
        <div className="note" data-tone="bad">
          <b>강제 마감된 회차입니다.</b> 사유: {rs.sealed_reason}
        </div>
      )}

      {rs.judging_ended_at && !rs.sealed_at && (
        <div className="note" data-tone="brass">
          심사가 종료됐지만 <b>점수 수집은 계속 열려 있습니다.</b> 심사위원이 인터넷에 연결될 때 점수가 올라옵니다.
        </div>
      )}

      {rs.sealed_at && state.currentRound === view && view < 3 && (
        <div className="note" data-tone="ok">
          {view}차가 마감됐습니다. <b>{view + 1}차로 전환</b>할 수 있습니다. 전환하면 심사위원과 학생 전원이 다시 로그인해야 합니다.
          <div style={{ marginTop: 9 }}>
            <button className="mini hot" onClick={() => setAsk({ kind: 'switch', to: view + 1 })}>
              {view + 1}차로 전환
            </button>
          </div>
        </div>
      )}

      <h2 style={{ marginTop: 28 }}>{rs.judging_ended_at ? '점수 수신 현황' : '자료 수신 현황'}</h2>
      <p className="sub">
        분모 90은 학생 30명 × 작품 3개입니다. 학생이 작품을 덜 내도 분모는 바뀌지 않습니다.
      </p>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>심사위원</th><th>홈 화면 추가</th><th>자료 받은 시각</th>
              <th>심사 시작</th><th>채점</th><th>서버 수신</th><th>마지막 전송</th>
            </tr>
          </thead>
          <tbody>
            {prog?.judges.map((j) => {
              const s = prog.sessions.find((x) => x.name === j.name);
              const pct = Math.round((j.filled / Math.max(j.totalSlots, 1)) * 100);
              return (
                <tr key={j.judgeId}>
                  <td><b>{j.name}</b></td>
                  <td>{s?.pwaInstalled
                    ? <span className="pill ok">완료</span>
                    : <span className="pill no">확인 안 됨</span>}</td>
                  <td>{s?.lastFetchAt ? when(s.lastFetchAt) : <span className="pill no">미접속</span>}</td>
                  <td>{s?.startedAt ? when(s.startedAt) : <span className="pill wait">전</span>}</td>
                  <td className="num">
                    <span className="bar-mini"><i style={{ width: `${pct}%` }} /></span>
                    <span style={{ marginLeft: 8 }}>{j.filled} / {j.totalSlots}</span>
                  </td>
                  <td className="num">
                    {j.synced}
                    {j.filled > j.synced && <span className="pill no" style={{ marginLeft: 6 }}>미수신 {j.filled - j.synced}</span>}
                  </td>
                  <td>{s?.lastSyncAt ? when(s.lastSyncAt) : '—'}</td>
                </tr>
              );
            })}
            {!prog?.judges.length && (
              <tr><td colSpan={7} style={{ color: 'var(--muted)' }}>
                {view}차에 배정된 심사위원이 없습니다. 심사위원 탭에서 참여 회차를 지정하세요.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {canReset && (
        <div style={{ marginTop: 40, paddingTop: 20, borderTop: '1px solid var(--line)' }}>
          <div className="note" data-tone="bad" style={{ margin: 0 }}>
            <b>테스트 모드가 켜져 있습니다.</b> 리허설용 초기화 기능이 열려 있습니다.
            실제 심사 전에 Render 환경변수에서 <code>ALLOW_RESET</code>을 지우세요.
            지우면 이 영역과 기능이 함께 사라집니다.
            <div style={{ marginTop: 10 }}>
              <button className="mini warn" onClick={() => { setConfirmWord(''); setKeepSubs(false); setAsk({ kind: 'reset' }); }}>
                전체 초기화
              </button>
            </div>
          </div>
        </div>
      )}

      {ask?.kind === 'reset' && (
        <Modal onClose={() => setAsk(null)}>
          <h3>모든 심사 데이터를 지웁니다</h3>
          <p>리허설을 처음부터 다시 하기 위한 기능입니다. 되돌릴 수 없습니다.</p>
          <ul>
            <li>점수와 수정 이력</li>
            <li>회차 진행 상태 (전부 1차 시작 전으로)</li>
            <li>심사위원 접속·시작 기록</li>
            <li>{keepSubs ? '학생 제출물은 남깁니다' : '학생 제출물과 작품 정보'}</li>
          </ul>
          <div className="note" data-tone="ok">
            학생 명단, 심사위원 계정, 비밀번호는 지우지 않습니다. 매번 다시 만들 필요가 없습니다.
          </div>
          <label className="lab" style={{ marginBottom: 10 }}>
            <input type="checkbox" checked={keepSubs} onChange={(e) => setKeepSubs(e.target.checked)}
                   style={{ marginRight: 6 }} />
            학생 제출물은 남기고 점수만 지우기
          </label>
          <label className="lab">
            확인을 위해 <b>초기화</b>를 입력하세요
            {confirmOk && <span style={{ color: 'var(--ok)', marginLeft: 8 }}>확인됨</span>}
          </label>
          {/*
            한글은 조합 방식으로 입력된다. '초기화'를 치면 마지막 글자가
            아직 조합 중이라 onChange가 늦게 오거나 오지 않을 때가 있다.
            화면에는 다 쳐진 것처럼 보이는데 값은 '초기'까지만 들어와
            버튼이 끝내 열리지 않는다.
            조합이 끝나는 시점(onCompositionEnd)에 값을 한 번 더 맞춘다.
          */}
          <input type="text" style={{ width: '100%' }} value={confirmWord}
                 autoComplete="off"
                 onChange={(e) => setConfirmWord(e.target.value)}
                 onCompositionEnd={(e) => setConfirmWord(e.currentTarget.value)}
                 onBlur={(e) => setConfirmWord(e.currentTarget.value)} />
          <div className="row">
            <button className="mini" onClick={() => setAsk(null)}>취소</button>
            <button className="mini warn" disabled={!confirmOk}
                    onClick={() => run(() => api.resetAll(keepSubs), () => setAsk(null))}>
              초기화
            </button>
          </div>
        </Modal>
      )}

      {ask?.kind === 'closed' && (
        <Modal onClose={() => setAsk(null)}>
          <h3>{view}차 제출을 마감했습니다</h3>
          <p>미제출 {ask.names.length}명</p>
          {ask.names.length > 0
            ? <ul>{ask.names.map((n) => <li key={n}>{n}</li>)}</ul>
            : <div className="note" data-tone="ok">전원 제출했습니다.</div>}
          <div className="note" data-tone="brass">
            개별 학생만 다시 열어야 하면 학생 탭에서 사유와 함께 처리하세요. 기록이 남습니다.
          </div>
          <div className="row"><button className="mini hot" onClick={() => setAsk(null)}>확인</button></div>
        </Modal>
      )}

      {ask?.kind === 'switch' && (
        <Modal onClose={() => setAsk(null)}>
          <h3>{ask.to}차로 전환합니다</h3>
          <p>심사위원과 학생 전원이 강제 로그아웃되고 다시 로그인해야 합니다.</p>
          <div className="note" data-tone="brass">
            심사위원 태블릿에 아직 올라오지 않은 점수가 있어도 기기에서 지워지지 않습니다.
            다시 로그인하면 그대로 전송됩니다.
          </div>
          <div className="row">
            <button className="mini" onClick={() => setAsk(null)}>취소</button>
            <button className="mini hot" onClick={() => run(() => api.switchRound(ask.to), () => setAsk(null))}>
              전환
            </button>
          </div>
        </Modal>
      )}

      {ask?.kind === 'blocked' && (
        <Modal onClose={() => setAsk(null)}>
          <h3>아직 도착하지 않은 점수가 있습니다</h3>
          <p>해당 심사위원의 태블릿을 인터넷에 연결하면 자동으로 올라옵니다.</p>
          <ul>
            {ask.pending.map((p) => <li key={p.name}><b>{p.name}</b> · 미수신 {p.missing}건</li>)}
          </ul>
          <div className="note" data-tone="bad">
            기기를 쓸 수 없는 상황이라면 강제로 마감할 수 있습니다.
            미수신분은 종이 심사지를 근거로 점수 탭에서 대신 기입하세요.
          </div>
          <label className="lab">강제 마감 사유</label>
          <textarea value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onCompositionEnd={(e) => setReason(e.currentTarget.value)}
                    placeholder="예: 심사위원 B 태블릿 파손. 종이 심사지로 대체 기입 예정" />
          <div className="row">
            <button className="mini" onClick={() => setAsk(null)}>돌아가기</button>
            <button className="mini warn" disabled={!reason.trim()}
                    onClick={() => run(() => api.seal(view, { force: true, reason: reason.trim() }),
                                       () => setAsk(null))}>
              강제 마감
            </button>
          </div>
        </Modal>
      )}

      {ask?.kind === 'unseal' && (
        <Modal onClose={() => setAsk(null)}>
          <h3>{view}차 마감을 해제합니다</h3>
          <p>해제 사유를 남겨야 합니다. 기록에 남습니다.</p>
          <textarea value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onCompositionEnd={(e) => setReason(e.currentTarget.value)}
                    placeholder="예: 심사위원 A의 점수가 뒤늦게 도착함" />
          <div className="row">
            <button className="mini" onClick={() => setAsk(null)}>취소</button>
            <button className="mini hot" disabled={!reason.trim()}
                    onClick={() => run(() => api.unseal(view, reason.trim()), () => setAsk(null))}>
              마감 해제
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">{children}</div>
    </div>
  );
}
