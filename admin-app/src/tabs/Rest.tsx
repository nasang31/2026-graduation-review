import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Fragment } from 'react';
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
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ studentNo: '', name: '' });
  const [remove, setRemove] = useState<{ row: api.StudentRow; impact: any } | null>(null);
  const [photo, setPhoto] = useState<{ url: string; label: string } | null>(null);
  const [broken, setBroken] = useState<{ studentNo: string; name: string }[]>([]);

  const load = useCallback(async (r: number) => {
    try { const d = await api.getSubmissions(r); setRows(d.students); setRound(r); }
    catch (e: any) { onError(e.message); }
  }, [onError]);

  const checkPasswords = useCallback(async () => {
    try { setBroken((await api.passwordStatus()).broken); } catch { /* 조용히 넘어간다 */ }
  }, []);

  useEffect(() => { api.getState().then((s) => load(s.currentRound)); checkPasswords(); },
            [load, checkPasswords]);

  const shown = rows.filter((r) =>
    filter === 'all' ? true : filter === 'no' ? !r.isSubmitted : r.presentCount < 3);

  return (
    <div className="page">
      <h2>학생</h2>
      <p className="sub">
        작품 수는 작품명과 대표 이미지가 모두 있는 것만 셉니다. 둘 중 하나가 없으면 미제출로 보고 0점으로 집계됩니다.
      </p>

      {broken.length > 0 && (
        <div className="note" data-tone="bad">
          <b>{broken.length}명의 비밀번호가 준비되지 않았습니다.</b>{' '}
          이 학생들은 학번을 정확히 입력해도 로그인할 수 없습니다.
          명단을 데이터베이스에 직접 넣으면 비밀번호가 함께 만들어지지 않기 때문입니다.
          <div style={{ marginTop: 8, fontSize: 12, color: 'var(--muted)' }}>
            {broken.slice(0, 8).map((b) => `${b.name}(${b.studentNo})`).join(', ')}
            {broken.length > 8 && ` 외 ${broken.length - 8}명`}
          </div>
          <div style={{ marginTop: 10 }}>
            <button className="mini hot" onClick={async () => {
              try {
                const r = await api.initPasswords(false);
                await checkPasswords(); await load(round);
                onError(`${r.count}명의 비밀번호를 학번으로 만들었습니다.`);
              } catch (e: any) { onError(e.message); }
            }}>
              지금 만들기 · 초기 비밀번호는 학번
            </button>
          </div>
        </div>
      )}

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
                <td>
                  {/* 이미 저장된 이미지를 보여줄 뿐이다. 새로 만들거나 쌓이는 것은 없다. */}
                  <div className="thumbs">
                    {(r.works ?? []).map((w) => (
                      <button key={w.seq} className="thumb" title={`작품 ${w.seq} · ${w.title ?? ''}`}
                              onClick={() => w.imagePath && setPhoto({ url: w.imagePath, label: `${r.name} · 작품 ${w.seq}` })}>
                        {w.imagePath
                          ? <img src={w.imagePath} alt={`작품 ${w.seq}`} loading="lazy" />
                          : <span>{w.seq}</span>}
                      </button>
                    ))}
                    {(r.works ?? []).length === 0 && <span style={{ color: 'var(--faint)' }}>—</span>}
                  </div>
                </td>
                <td>{r.pwChanged ? <span className="pill ok">변경함</span> : <span className="pill no">학번 그대로</span>}</td>
                <td>{r.unlockedAt ? <span className="pill brass">{when(r.unlockedAt)}</span> : '—'}</td>
                <td>
                  <button className="mini" onClick={() => { setReason(''); setUnlock(r); }}>제출 열기</button>{' '}
                  <button className="mini" onClick={async () => {
                    await api.resetPassword(r.studentNo); await load(round);
                  }}>비번 초기화</button>{' '}
                  {/* 90장 중 한 장이 잘못 나왔을 때 전체를 다시 인쇄하지 않아도 된다 */}
                  <button className="mini" onClick={async () => {
                    try { await api.openHandouts(round, r.studentNo); }
                    catch (e: any) { onError(e.message); }
                  }}>배포지</button>{' '}
                  <button className="mini warn" onClick={async () => {
                    try {
                      setReason('');
                      setRemove({ row: r, impact: await api.deleteImpact(r.studentNo) });
                    } catch (e: any) { onError(e.message); }
                  }}>삭제</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
        <button className="mini hot" onClick={() => { setForm({ studentNo: '', name: '' }); setAdding(true); }}>
          학생 추가
        </button>
        <span style={{ flex: 1 }} />
        <button className="mini" onClick={async () => {
          try { await api.download(`/admin/export/submissions?round=${round}`, '제출현황.csv'); }
          catch (e: any) { onError(e.message); }
        }}>
          {round}차 제출현황 내려받기
        </button>
      </div>

      {photo && (
        <div className="lightbox" onClick={() => setPhoto(null)}>
          <img src={photo.url} alt={photo.label} />
          <span>{photo.label}</span>
        </div>
      )}

      {adding && (
        <Modal onClose={() => setAdding(false)}>
          <h3>학생 추가</h3>
          <p>계정이 함께 만들어집니다. 초기 비밀번호는 학번이고 첫 로그인에서 변경을 요구합니다.</p>
          <label className="lab">학번</label>
          <input type="text" inputMode="numeric" style={{ width: '100%', marginBottom: 12 }}
                 value={form.studentNo}
                 onChange={(e) => setForm({ ...form, studentNo: e.target.value.replace(/[^0-9]/g, '') })} />
          <label className="lab">이름</label>
          <input type="text" style={{ width: '100%' }} value={form.name}
                 onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <div className="row">
            <button className="mini" onClick={() => setAdding(false)}>취소</button>
            <button className="mini hot" disabled={form.studentNo.length < 6 || !form.name.trim()}
                    onClick={async () => {
                      try {
                        await api.addStudent(form.studentNo, form.name.trim());
                        setAdding(false); await load(round);
                      } catch (e: any) { onError(e.message); }
                    }}>추가</button>
          </div>
        </Modal>
      )}

      {remove && (
        <Modal onClose={() => setRemove(null)}>
          <h3>{remove.row.name} 학생을 명단에서 지웁니다</h3>
          <p>되돌릴 수 없습니다. 아래 자료가 함께 사라집니다.</p>
          <ul>
            <li>제출 기록 {remove.impact.submissions}건</li>
            <li>제출한 작품 {remove.impact.artworks}개</li>
            <li><b>매겨진 점수 {remove.impact.scores}건</b></li>
          </ul>
          {remove.impact.scores > 0 && (
            <div className="note" data-tone="bad">
              이미 심사가 진행된 학생입니다. 점수까지 사라지므로 정말 명단에서 빼야 하는 경우에만 지우세요.
            </div>
          )}
          <label className="lab">사유 <span style={{ color: 'var(--danger)' }}>필수</span></label>
          <textarea value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onCompositionEnd={(e) => setReason(e.currentTarget.value)}
                    placeholder="예: 2026-2학기 자퇴" />
          <div className="row">
            <button className="mini" onClick={() => setRemove(null)}>취소</button>
            <button className="mini warn" disabled={!reason.trim()}
                    onClick={async () => {
                      try {
                        await api.deleteStudent(remove.row.studentNo, reason.trim());
                        setRemove(null); await load(round);
                      } catch (e: any) { onError(e.message); }
                    }}>명단에서 지우기</button>
          </div>
        </Modal>
      )}

      {unlock && (
        <Modal onClose={() => setUnlock(null)}>
          <h3>{unlock.name} 학생의 제출을 다시 엽니다</h3>
          <p>마감 후에도 이 학생만 수정할 수 있게 됩니다. 사유가 기록에 남습니다.</p>
          <textarea value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onCompositionEnd={(e) => setReason(e.currentTarget.value)}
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
  const [edit, setEdit] = useState<api.Judge | null>(null);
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
          <thead><tr><th>이름</th><th>아이디</th><th>참여 회차</th><th></th></tr></thead>
          <tbody>
            {judges.map((j) => (
              <tr key={j.id}>
                <td><b>{j.name}</b></td>
                <td style={{ color: 'var(--muted)' }}>{j.loginId}</td>
                <td>{[1, 2, 3].map((n) => (
                  <span key={n} className={`pill ${j.rounds.includes(n) ? 'ok' : 'wait'}`}
                        style={{ marginRight: 5 }}>{n}차</span>
                ))}</td>
                <td>
                  <button className="mini" onClick={() => {
                    setForm({ name: j.name, loginId: j.loginId, password: '', rounds: [...j.rounds] });
                    setEdit(j);
                  }}>수정</button>{' '}
                  <button className="mini warn" onClick={async () => {
                    if (!confirm(`${j.name} 심사위원을 삭제합니다. 계속할까요?`)) return;
                    try { await api.deleteJudge(j.id); await load(); }
                    catch (e: any) {
                      onError(e.body?.hint ? `${e.message} ${e.body.hint}` : e.message);
                    }
                  }}>삭제</button>
                </td>
              </tr>
            ))}
            {!judges.length && <tr><td colSpan={4} style={{ color: 'var(--muted)' }}>등록된 심사위원이 없습니다.</td></tr>}
          </tbody>
        </table>
      </div>

      <button className="mini hot" disabled={judges.length >= 6} onClick={() => setOpen(true)}>
        {judges.length >= 6 ? '6명이 모두 등록되었습니다' : '심사위원 추가'}
      </button>

      {edit && (
        <Modal onClose={() => setEdit(null)}>
          <h3>{edit.name} 심사위원 수정</h3>
          <p>비밀번호는 저장된 값을 볼 수 없습니다. 바꿀 때만 입력하세요.</p>

          <label className="lab">이름</label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.name}
                 onChange={(e) => setForm({ ...form, name: e.target.value })}
                 onCompositionEnd={(e) => setForm({ ...form, name: e.currentTarget.value })} />

          <label className="lab">아이디</label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.loginId}
                 onChange={(e) => setForm({ ...form, loginId: e.target.value })} />

          <label className="lab">새 비밀번호 <span style={{ color: 'var(--faint)', fontWeight: 400 }}>비워 두면 그대로</span></label>
          <input type="text" style={{ width: '100%', marginBottom: 12 }} value={form.password}
                 placeholder="바꾸지 않으려면 비워 두세요"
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
          <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
            이미 점수를 매긴 회차는 뺄 수 없습니다.
          </p>

          <div className="row">
            <button className="mini" onClick={() => setEdit(null)}>취소</button>
            <button className="mini hot"
                    disabled={!form.name || form.loginId.length < 3 || !form.rounds.length
                              || (form.password.length > 0 && form.password.length < 6)}
                    onClick={async () => {
                      try {
                        await api.editJudge(edit.id, {
                          name: form.name, loginId: form.loginId, rounds: form.rounds,
                          ...(form.password ? { password: form.password } : {}),
                        });
                        setEdit(null); await load();
                      } catch (e: any) { onError(e.message); }
                    }}>저장</button>
          </div>
        </Modal>
      )}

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
  const [round, setRound] = useState(1);
  const [sb, setSb] = useState<api.Scoreboard | null>(null);

  useEffect(() => { api.getResults().then(setD).catch((e) => onError(e.message)); }, [onError]);
  useEffect(() => { api.getScoreboard(round).then(setSb).catch((e) => onError(e.message)); },
            [round, onError]);

  if (!d) return <div className="page"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;

  return (
    <div className="page">
      <h2>결과</h2>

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

      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button className="mini" onClick={async () => {
          try { await api.download('/admin/export/full', '전체백업.csv'); }
          catch (e: any) { onError(e.message); }
        }}>전체 백업 내려받기</button>
        <button className="mini hot" disabled={!d.canFinalize} onClick={async () => {
          try { await api.download('/admin/export/final', '성적.csv'); }
          catch (e: any) { onError(e.message); }
        }}>성적용 내려받기</button>
        {!d.canFinalize && (
          <span style={{ color: 'var(--muted)', fontSize: 12, alignSelf: 'center' }}>
            세 회차가 모두 마감되어야 성적용을 받을 수 있습니다
          </span>
        )}
      </div>

      {/* 회차별 점수표 — 작품명과 작품별 점수를 함께 본다.
          작품별로 보면 어느 작품이 계속 약한지가 드러난다. 수업 지도에 쓸 정보다. */}
      <h2 style={{ marginTop: 8 }}>회차별 점수표</h2>
      <p className="sub">
        작품별 점수는 그 작품을 채점한 심사위원들의 평균입니다. 미제출 작품은 0점으로 집계됩니다.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 14 }}>
        <div className="roundpick">
          {[1, 2, 3].map((n) => (
            <button key={n} aria-pressed={round === n} onClick={() => setRound(n)}>{n}차</button>
          ))}
        </div>
        {sb && !sb.sealed && <span className="pill wait">마감 전 · 값이 바뀔 수 있습니다</span>}
        {sb?.forceSealed && <span className="pill no">강제 마감된 회차</span>}
        <span style={{ flex: 1 }} />
        <button className="mini" onClick={async () => {
          try { await api.download(`/admin/export/scoreboard?round=${round}`, '점수표.csv'); }
          catch (e: any) { onError(e.message); }
        }}>{round}차 점수표 내려받기</button>
        <button className="mini" onClick={async () => {
          try { await api.openHandouts(round); } catch (e: any) { onError(e.message); }
        }}>수업용 배포지 인쇄</button>
      </div>

      <div className="tablewrap" style={{ marginBottom: 32 }}>
        <table>
          <thead>
            <tr>
              <th>학번</th><th>이름</th>
              <th>작품 1</th><th className="num">점수</th>
              <th>작품 2</th><th className="num">점수</th>
              <th>작품 3</th><th className="num">점수</th>
              <th className="num">{round}차 평균</th>
            </tr>
          </thead>
          <tbody>
            {sb?.students.map((s) => (
              <tr key={s.studentNo}>
                <td style={{ color: 'var(--muted)' }}>{s.studentNo}</td>
                <td><b>{s.name}</b></td>
                {s.works.map((w) => (
                  <Fragment key={w.seq}>
                    <td className="wide" style={{ maxWidth: 200, overflow: 'hidden',
                                                  textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {w.isPresent ? (w.title ?? '—') : <span style={{ color: 'var(--faint)' }}>미제출</span>}
                    </td>
                    <td className="num">
                      {w.isPresent
                        ? <>
                            {w.score!.toFixed(1)}
                            {w.judged > 0 && w.judged < 4 &&
                              <span className="pill wait" style={{ marginLeft: 5 }}>{w.judged}명</span>}
                          </>
                        : <span style={{ color: 'var(--faint)' }}>0</span>}
                    </td>
                  </Fragment>
                ))}
                <td className="num"><b>{s.roundScore.toFixed(2)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>최종 결과</h2>
      <p className="sub">최종 = 1차 × 0.2 + 2차 × 0.3 + 3차 × 0.5</p>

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
