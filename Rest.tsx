import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Modal } from './Operations';

const when = (s: string | null) =>
  s ? new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

// ================================================================
// 학생
// ================================================================
export function Students({ onError }: { onError: (m: string) => void }) {
  const [round, setRound] = useState(1);
  const [rows, setRows] = useState<api.StudentRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'no' | 'short'>('all');
  const [unlock, setUnlock] = useState<api.StudentRow | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async (r: number) => {
    try { const d = await api.getSubmissions(r); setRows(d.students); setRound(r); }
    catch (e: any) { onError(e.message); }
  }, [onError]);

  useEffect(() => { api.getState().then((s) => load(s.currentRound)); }, [load]);

  const shown = rows.filter((r) =>
    filter === 'all' ? true : filter === 'no' ? !r.isSubmitted : r.presentCount < 3);

  return (
    <div className="page">
      <h2>학생</h2>
      <p className="sub">
        작품 수는 작품명과 대표 이미지가 모두 있는 것만 셉니다. 둘 중 하나가 없으면 미제출로 보고 0점으로 집계됩니다.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <div className="roundpick">
          {[1, 2, 3].map((n) => <button key={n} aria-pressed={round === n} onClick={() => load(n)}>{n}차</button>)}
        </div>
        <span style={{ width: 12 }} />
        <div className="roundpick">
          <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>전체 {rows.length}</button>
          <button aria-pressed={filter === 'no'} onClick={() => setFilter('no')}>
            미제출 {rows.filter((r) => !r.isSubmitted).length}
          </button>
          <button aria-pressed={filter === 'short'} onClick={() => setFilter('short')}>
            작품 미달 {rows.filter((r) => r.presentCount < 3).length}
          </button>
        </div>
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>학번</th><th>이름</th><th>제출</th><th>제출 시각</th><th>작품</th>
                <th>비밀번호</th><th>개별 열기</th><th></th></tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.studentNo}>
                <td style={{ color: 'var(--muted)' }}>{r.studentNo}</td>
                <td><b>{r.name}</b></td>
                <td>{r.isSubmitted ? <span className="pill ok">완료</span> : <span className="pill no">미제출</span>}</td>
                <td>{when(r.submittedAt)}</td>
                <td className="num">
                  {r.presentCount} / 3
                  {r.presentCount < 3 && <span className="pill wait" style={{ marginLeft: 6 }}>미달</span>}
                </td>
                <td>{r.pwChanged ? <span className="pill ok">변경함</span> : <span className="pill no">학번 그대로</span>}</td>
                <td>{r.unlockedAt ? <span className="pill brass">{when(r.unlockedAt)}</span> : '—'}</td>
                <td>
                  <button className="mini" onClick={() => { setReason(''); setUnlock(r); }}>제출 열기</button>{' '}
                  <button className="mini" onClick={async () => {
                    await api.resetPassword(r.studentNo); await load(round);
                  }}>비번 초기화</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {unlock && (
        <Modal onClose={() => setUnlock(null)}>
          <h3>{unlock.name} 학생의 제출을 다시 엽니다</h3>
          <p>마감 후에도 이 학생만 수정할 수 있게 됩니다. 사유가 기록에 남습니다.</p>
          <textarea value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="예: 이미지 파일이 손상되어 재업로드 요청" />
          <div className="row">
            <button className="mini" onClick={() => setUnlock(null)}>취소</button>
            <button className="mini hot" disabled={!reason.trim()} onClick={async () => {
              try { await api.unlockStudent(unlock.studentNo, reason.trim()); setUnlock(null); await load(round); }
              catch (e: any) { onError(e.message); }
            }}>열기</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ================================================================
// 심사위원
// ================================================================
export function Judges({ onError }: { onError: (m: string) => void }) {
  const [judges, setJudges] = useState<api.Judge[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', loginId: '', password: '', rounds: [1, 2, 3] as number[] });

  const load = useCallback(async () => {
    try { setJudges((await api.getJudges()).judges); } catch (e: any) { onError(e.message); }
  }, [onError]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="page">
      <h2>심사위원</h2>
      <p className="sub">
        최대 6명입니다. 참여 회차로 체크한 차수의 자료만 열립니다. 3차 합류자는 1·2차를 볼 수 없습니다.
      </p>

      <div className="tablewrap" style={{ marginBottom: 16 }}>
        <table>
          <thead><tr><th>이름</th><th>아이디</th><th>참여 회차</th></tr></thead>
          <tbody>
            {judges.map((j) => (
              <tr key={j.id}>
                <td><b>{j.name}</b></td>
                <td style={{ color: 'var(--muted)' }}>{j.loginId}</td>
                <td>{[1, 2, 3].map((n) => (
                  <span key={n} className={`pill ${j.rounds.includes(n) ? 'ok' : 'wait'}`}
                        style={{ marginRight: 5 }}>{n}차</span>
                ))}</td>
              </tr>
            ))}
            {!judges.length && <tr><td colSpan={3} style={{ color: 'var(--muted)' }}>등록된 심사위원이 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>

      <button className="mini hot" disabled={judges.length >= 6} onClick={() => setOpen(true)}>
        {judges.length >= 6 ? '6명이 모두 등록되었습니다' : '심사위원 추가'}
      </button>

      {open && (
        <Modal onClose={() => setOpen(false)}>
          <h3>심사위원 추가</h3>
          <p>아이디와 비밀번호는 관리자가 만들어 직접 전달합니다.</p>

          <label className="lab">이름</label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.name}
                 onChange={(e) => setForm({ ...form, name: e.target.value })} />

          <label className="lab">아이디</label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.loginId}
                 onChange={(e) => setForm({ ...form, loginId: e.target.value })} />

          <label className="lab">비밀번호 <span style={{ color: 'var(--faint)', fontWeight: 400 }}>6자 이상</span></label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.password}
                 onChange={(e) => setForm({ ...form, password: e.target.value })} />

          <label className="lab">참여 회차</label>
          <div className="roundpick">
            {[1, 2, 3].map((n) => (
              <button key={n} aria-pressed={form.rounds.includes(n)}
                      onClick={() => setForm({
                        ...form,
                        rounds: form.rounds.includes(n)
                          ? form.rounds.filter((x) => x !== n)
                          : [...form.rounds, n].sort(),
                      })}>{n}차</button>
            ))}
          </div>

          <div className="row">
            <button className="mini" onClick={() => setOpen(false)}>취소</button>
            <button className="mini hot"
                    disabled={!form.name || form.loginId.length < 3 || form.password.length < 6 || !form.rounds.length}
                    onClick={async () => {
                      try {
                        await api.addJudge(form);
                        setOpen(false);
                        setForm({ name: '', loginId: '', password: '', rounds: [1, 2, 3] });
                        await load();
                      } catch (e: any) { onError(e.message); }
                    }}>추가</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ================================================================
// 결과
// ================================================================
export function Results({ onError }: { onError: (m: string) => void }) {
  const [d, setD] = useState<Awaited<ReturnType<typeof api.getResults>> | null>(null);

  useEffect(() => { api.getResults().then(setD).catch((e) => onError(e.message)); }, [onError]);

  if (!d) return <div className="page"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;

  return (
    <div className="page">
      <h2>결과</h2>
      <p className="sub">최종 = 1차 × 0.2 + 2차 × 0.3 + 3차 × 0.5</p>

      {!d.canFinalize && (
        <div className="note" data-tone="brass">
          <b>{d.unsealedRounds.join('·')}차가 아직 마감되지 않았습니다.</b>{' '}
          세 회차가 모두 마감되기 전에는 결과를 확정할 수 없습니다. 아래 점수는 현재까지 들어온 값 기준입니다.
        </div>
      )}

      {d.forceSealedRounds.length > 0 && (
        <div className="note" data-tone="bad">
          <b>{d.forceSealedRounds.join('·')}차는 강제 마감된 회차입니다.</b>{' '}
          미수신 점수가 있는 상태로 닫혔을 수 있습니다. 확정 전에 점수 탭에서 빈 셀을 확인하세요.
        </div>
      )}

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>순위</th><th>학번</th><th>이름</th>
                <th className="num">1차</th><th className="num">2차</th><th className="num">3차</th>
                <th className="num">최종</th></tr>
          </thead>
          <tbody>
            {d.results.map((r, i) => (
              <tr key={r.studentNo}>
                <td style={{ color: 'var(--muted)' }}>{i + 1}</td>
                <td style={{ color: 'var(--muted)' }}>{r.studentNo}</td>
                <td><b>{r.name}</b></td>
                <td className="num">{r.r1?.toFixed(2)}</td>
                <td className="num">{r.r2?.toFixed(2)}</td>
                <td className="num">{r.r3?.toFixed(2)}</td>
                <td className="num"><b>{r.finalScore?.toFixed(2)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
