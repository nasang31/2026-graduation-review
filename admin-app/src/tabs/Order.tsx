import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';

/**
 * 심사 순서.
 *
 * 관리자가 정하고 심사위원 전원이 같은 순서를 따른다.
 * 회차마다 따로 정한다. 1차에서 본 순서를 3차에도 쓸 이유가 없다.
 *
 * 번호를 직접 입력받는다. 30명을 드래그로 옮기는 것보다
 * 종이에 적어 온 순서를 그대로 옮겨 적는 편이 빠르다.
 * 저장 전에는 아무것도 서버에 가지 않는다. 다 적고 한 번에 보낸다.
 */
export default function Order({ onError }: { onError: (m: string) => void }) {
  const [round, setRound] = useState(1);
  const [rows, setRows] = useState<api.OrderRow[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (r: number) => {
    try {
      const d = await api.getOrder(r);
      setRows(d.students);
      setDraft(Object.fromEntries(d.students.map((s) => [s.studentNo, s.order?.toString() ?? ''])));
      setRound(r);
      setSaved(true);
    } catch (e: any) { onError(e.message); }
  }, [onError]);

  useEffect(() => { api.getState().then((s) => load(s.currentRound)); }, [load]);

  const numbers = Object.values(draft).map((v) => v.trim()).filter(Boolean);
  const dup = numbers.filter((n, i) => numbers.indexOf(n) !== i);
  const assigned = numbers.length;

  async function save() {
    setBusy(true);
    try {
      await api.putOrder(round, rows.map((r) => ({
        studentNo: r.studentNo,
        order: draft[r.studentNo]?.trim() ? Number(draft[r.studentNo]) : null,
      })));
      await load(round);
    } catch (e: any) { onError(e.message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <h2>심사 순서</h2>
      <p className="sub">
        번호를 입력해 순서를 정합니다. 심사위원 화면과 종이 심사지가 이 순서로 나옵니다.
        비워 두면 그 학생은 번호가 매겨진 학생들 뒤에 학번 순으로 붙습니다.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <div className="roundpick">
          {[1, 2, 3].map((n) => (
            <button key={n} aria-pressed={round === n}
                    onClick={() => { if (saved || confirm('저장하지 않은 변경이 사라집니다. 이동할까요?')) load(n); }}>
              {n}차
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <button className="mini" onClick={async () => {
          if (!confirm(`${round}차 순서를 학번 순으로 다시 매깁니다. 계속할까요?`)) return;
          try { await api.resetOrder(round); await load(round); }
          catch (e: any) { onError(e.message); }
        }}>학번 순으로 채우기</button>
        <button className="mini hot" disabled={busy || saved || dup.length > 0} onClick={save}>
          {busy ? '저장 중' : '순서 저장'}
        </button>
        <button className="mini" onClick={async () => {
          if (!saved && !confirm('저장하지 않은 순서는 반영되지 않습니다. 그대로 인쇄할까요?')) return;
          try { await api.openSheets(round); } catch (e: any) { onError(e.message); }
        }}>종이 심사서 인쇄</button>
      </div>

      {dup.length > 0 && (
        <div className="note" data-tone="bad">
          <b>{[...new Set(dup)].join(', ')}번이 중복됩니다.</b> 같은 번호가 둘이면 순서가 정해지지 않습니다.
        </div>
      )}
      {!saved && dup.length === 0 && (
        <div className="note" data-tone="brass">
          아직 저장되지 않았습니다. <b>순서 저장</b>을 눌러야 심사위원 화면에 반영됩니다.
        </div>
      )}

      <div className="tablewrap">
        <table>
          <thead>
            <tr><th style={{ width: 90 }}>순서</th><th>학번</th><th>이름</th>
                <th>제출</th><th>작품</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const v = draft[r.studentNo] ?? '';
              const isDup = v.trim() !== '' && dup.includes(v.trim());
              return (
                <tr key={r.studentNo}>
                  <td>
                    <input
                      type="text" inputMode="numeric" value={v}
                      style={{
                        width: 62, textAlign: 'center',
                        borderColor: isDup ? 'var(--danger)' : undefined,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                      onChange={(e) => {
                        setDraft({ ...draft, [r.studentNo]: e.target.value.replace(/[^0-9]/g, '') });
                        setSaved(false);
                      }} />
                  </td>
                  <td style={{ color: 'var(--muted)' }}>{r.studentNo}</td>
                  <td><b>{r.name}</b></td>
                  <td>{r.isSubmitted
                    ? <span className="pill ok">완료</span>
                    : <span className="pill no">미제출</span>}</td>
                  <td className="num">{r.presentCount} / 3</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="sub" style={{ marginTop: 12 }}>
        {assigned}명에게 번호가 매겨져 있습니다. 전체 {rows.length}명.
        종이 심사서는 이 순서대로 인쇄되며 학생 1명당 1장입니다.
        심사위원 수만큼 부수를 뽑으세요.
      </p>
    </div>
  );
}
