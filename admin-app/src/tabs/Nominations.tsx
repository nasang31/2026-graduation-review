import { useCallback, useEffect, useState } from 'react';
import * as api from '../lib/api';

/**
 * 우수작 협의 자료.
 *
 * 점수 순이 아니라 **추천 수 순**으로 늘어놓는다.
 * 우수작은 점수로 정해지지 않는다. 협의로 정해지며 3등이 뽑히기도 한다.
 * 점수 순으로 보여주면 그 화면 자체가 '1등이 우수작'이라고 말하게 된다.
 *
 * 점수는 옆에 함께 두되 판단의 재료 중 하나로 남긴다.
 * 누가 누구를 올렸는지 이름까지 보여준다. 협의는 거기서 시작한다.
 */
export default function Nominations({ onError }: { onError: (m: string) => void }) {
  const [round, setRound] = useState(3);
  const [d, setD] = useState<Awaited<ReturnType<typeof api.getNominations>> | null>(null);

  const load = useCallback(async (r: number) => {
    try { setD(await api.getNominations(r)); setRound(r); }
    catch (e: any) { onError(e.message); }
  }, [onError]);

  useEffect(() => { load(3); }, [load]);

  if (!d) return <div className="page"><p style={{ color: 'var(--muted)' }}>불러오는 중</p></div>;

  const total = d.perJudge.reduce((a, p) => a + p.count, 0);

  return (
    <div className="page">
      <h2>우수작 후보</h2>
      <p className="sub">
        심사위원이 현장에서 표시한 논의 대상입니다. 점수와 무관하며 집계에 영향을 주지 않습니다.
        추천이 많은 순으로 보여드립니다.
      </p>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 16 }}>
        <div className="roundpick">
          {[1, 2, 3].map((n) => (
            <button key={n} aria-pressed={round === n} onClick={() => load(n)}>{n}차</button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <button className="mini" disabled={total === 0} onClick={async () => {
          try { await api.download(`/admin/export/nominations?round=${round}`, '우수작_후보.csv'); }
          catch (e: any) { onError(e.message); }
        }}>회의 자료 내려받기</button>
      </div>

      {total === 0 ? (
        <div className="note">
          {round}차에 표시된 후보가 없습니다. 심사위원이 채점 화면에서 <b>우수작 후보</b>를 누르면 여기에 모입니다.
        </div>
      ) : (
        <>
          <div className="note">
            심사위원별 선정 인원 —{' '}
            {d.perJudge.map((p) => `${p.name} ${p.count}명`).join(' · ')}
          </div>

          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 70 }}>추천</th>
                  <th>학번</th><th>이름</th>
                  <th>추천한 심사위원</th>
                  <th className="num">{round}차 점수</th>
                  <th className="num">최종</th>
                </tr>
              </thead>
              <tbody>
                {d.students.map((s) => (
                  <tr key={s.studentId}>
                    <td>
                      <span className="nom-count">{s.count}</span>
                    </td>
                    <td style={{ color: 'var(--muted)' }}>{s.studentNo}</td>
                    <td><b>{s.name}</b></td>
                    <td className="wide">{s.by.join(', ')}</td>
                    <td className="num">{s.roundScore?.toFixed(2)}</td>
                    <td className="num">{s.finalScore ? s.finalScore.toFixed(2) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="sub" style={{ marginTop: 12 }}>
            후보 {d.students.length}명 · 표시되지 않은 학생 {d.none}명.
            최종 선정은 협의로 정합니다. 이 순서가 결과는 아닙니다.
          </p>
        </>
      )}
    </div>
  );
}
