import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { Modal } from './Operations';

type Editing = {
  artworkId: number; judgeId: number; judgeName: string;
  studentName: string; seq: number; current?: api.ScoreCell;
};

export default function Scores({ onError }: { onError: (m: string) => void }) {
  const [round, setRound] = useState(1);
  const [data, setData] = useState<api.ScoreMatrix | null>(null);
  const [edit, setEdit] = useState<Editing | null>(null);
  const [grade, setGrade] = useState<string | null>(null);
  const [entryType, setEntryType] = useState<'paper' | 'admin'>('paper');
  const [reason, setReason] = useState('');
  const [history, setHistory] = useState<any[] | null>(null);

  const load = useCallback(async (r: number) => {
    try { setData(await api.getScores(r)); setRound(r); }
    catch (e: any) { onError(e.message); }
  }, [onError]);

  useEffect(() => {
    api.getState().then((s) => load(s.currentRound)).catch((e) => onError(e.message));
  }, [load, onError]);

  function openCell(e: Editing) {
    setEdit(e);
    setGrade(e.current?.grade ?? null);
    setEntryType(e.current?.entryType === 'admin' ? 'admin' : 'paper');
    setReason('');
  }

  /**
   * 칸 비우기.
   * 심사위원이 확정한 뒤 고치지 못하는 상황의 탈출구다.
   * 서버 점수를 지우면 태블릿이 다음 접속 때 그 칸의 잠금을 푼다.
   */
  async function reset() {
    if (!edit) return;
    try {
      await api.resetScore(edit.artworkId, edit.judgeId, reason.trim());
      setEdit(null);
      await load(round);
    } catch (e: any) { onError(e.message); }
  }

  async function save() {
    if (!edit || !grade) return;
    try {
      await api.putScore({
        artworkId: edit.artworkId, judgeId: edit.judgeId,
        grade, entryType, reason: reason.trim(),
      });
      setEdit(null);
      await load(round);
    } catch (e: any) { onError(e.message); }
  }

  return (
    <div className="page">
      <h2>점수</h2>
      <p className="sub">
        셀을 누르면 대신 기입할 수 있습니다. 관리자는 심사위원을 대신해 입력할 뿐이며 누구 몫인지와 사유가 함께 남습니다.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <div className="roundpick">
          {[1, 2, 3].map((n) => (
            <button key={n} aria-pressed={round === n} onClick={() => load(n)}>{n}차</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <span className="cell judge" style={{ padding: '3px 10px' }}>심사위원 입력</span>
        <span className="cell manual" style={{ padding: '3px 10px' }}>관리자 기입</span>
        <span className="cell absent" style={{ padding: '3px 10px' }}>미제출 작품</span>
        <button className="mini" onClick={async () => setHistory((await api.getHistory()).history)}>
          수정 이력
        </button>
      </div>

      {!data?.judges.length && (
        <div className="note" data-tone="bad">{round}차에 배정된 심사위원이 없습니다.</div>
      )}

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th rowSpan={2}>학번</th><th rowSpan={2}>이름</th>
              {[1, 2, 3].map((seq) => (
                <th key={seq} colSpan={Math.max(data?.judges.length ?? 1, 1)}
                    style={{ textAlign: 'center', borderLeft: '1px solid var(--line)' }}>
                  작품 {seq}
                </th>
              ))}
              <th rowSpan={2} className="num" style={{ borderLeft: '1px solid var(--line)' }}>회차 점수</th>
            </tr>
            <tr>
              {[1, 2, 3].flatMap((seq) =>
                (data?.judges ?? []).map((j, i) => (
                  <th key={`${seq}-${j.id}`} style={{ fontWeight: 400,
                        borderLeft: i === 0 ? '1px solid var(--line)' : undefined }}>
                    {j.name}
                  </th>
                ))
              )}
            </tr>
          </thead>
          <tbody>
            {data?.students.map((s) => (
              <tr key={s.studentId}>
                <td style={{ color: 'var(--muted)' }}>{s.studentNo}</td>
                <td><b>{s.name}</b></td>
                {[1, 2, 3].flatMap((seq) => {
                  const a = s.artworks.find((x) => x.seq === seq);
                  return (data?.judges ?? []).map((j, i) => {
                    const border = i === 0 ? '1px solid var(--line)' : undefined;
                    if (!a || !a.isPresent) {
                      return <td key={`${seq}-${j.id}`} style={{ borderLeft: border }}>
                        <span className="cell absent">—</span></td>;
                    }
                    const c = a.scores[j.id];
                    return (
                      <td key={`${seq}-${j.id}`} style={{ borderLeft: border }}>
                        <button
                          className={`cell ${c ? (c.entryType === 'judge' ? 'judge' : 'manual') : 'empty'}`}
                          title={c?.reason ?? undefined}
                          onClick={() => openCell({
                            artworkId: a.artworkId, judgeId: j.id, judgeName: j.name,
                            studentName: s.name, seq, current: c,
                          })}>
                          {c ? c.grade : '입력'}
                        </button>
                      </td>
                    );
                  });
                })}
                <td className="num" style={{ borderLeft: '1px solid var(--line)' }}>
                  <b>{s.roundScore?.toFixed(2)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <Modal onClose={() => setEdit(null)}>
          <h3>{edit.studentName} · 작품 {edit.seq}</h3>
          <p><b>{edit.judgeName}</b> 몫으로 기입합니다. 관리자 자격으로 점수를 주는 것이 아닙니다.</p>

          <label className="lab">등급</label>
          <div className="gradepick">
            {api.GRADES.map((g) => (
              <button key={g} aria-pressed={grade === g} onClick={() => setGrade(g)}>{g}</button>
            ))}
          </div>

          <label className="lab">입력 유형</label>
          <div className="roundpick" style={{ marginBottom: 14 }}>
            <button aria-pressed={entryType === 'paper'} onClick={() => setEntryType('paper')}>
              종이 심사지에서 옮김
            </button>
            <button aria-pressed={entryType === 'admin'} onClick={() => setEntryType('admin')}>
              관리자 판단
            </button>
          </div>

          <label className="lab">사유 <span style={{ color: 'var(--danger)' }}>필수</span></label>
          <textarea value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    onCompositionEnd={(e) => setReason(e.currentTarget.value)}
                    placeholder="예: 심사위원 태블릿 파손. 종이 심사지 기준으로 옮김" />

          {edit.current && (
            <div className="note" data-tone="brass" style={{ marginTop: 14, marginBottom: 0 }}>
              이미 <b>{edit.current.grade}</b>가 들어 있습니다. 덮어쓰지 않고 수정 기록이 한 줄 쌓입니다.
            </div>
          )}

          <div className="row" style={{ justifyContent: 'space-between' }}>
            {edit.current
              ? <button className="mini warn" disabled={!reason.trim()} onClick={reset}>
                  이 칸 비우기
                </button>
              : <span />}
            <span>
              <button className="mini" onClick={() => setEdit(null)}>취소</button>{' '}
              <button className="mini hot" disabled={!grade || !reason.trim()} onClick={save}>기입</button>
            </span>
          </div>

          {edit.current && (
            <p style={{ fontSize: 12, color: 'var(--muted)', margin: '12px 0 0' }}>
              비우면 심사위원 태블릿의 잠금도 함께 풀립니다. 해당 심사위원이 인터넷에 연결되면
              그 칸을 다시 매길 수 있게 됩니다. 지운 등급은 이력에 남습니다.
            </p>
          )}
        </Modal>
      )}

      {history && (
        <Modal onClose={() => setHistory(null)}>
          <h3>점수 수정 이력</h3>
          <p>덮어쓰지 않습니다. 언제 누가 왜 고쳤는지가 남습니다.</p>
          {history.length === 0
            ? <div className="note">아직 수정된 점수가 없습니다.</div>
            : <ul>
                {history.map((h: any) => (
                  <li key={h.id} style={{ marginBottom: 8 }}>
                    <b>{h.studentName}</b> 작품{h.seq} · {h.judgeName} · {h.oldGrade} → {h.newGrade}
                    <br /><span style={{ color: 'var(--muted)' }}>
                      {h.reason} · {new Date(h.changedAt).toLocaleString('ko-KR')}
                    </span>
                  </li>
                ))}
              </ul>}
          <div className="row"><button className="mini hot" onClick={() => setHistory(null)}>닫기</button></div>
        </Modal>
      )}
    </div>
  );
}
