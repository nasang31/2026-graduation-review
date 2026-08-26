import { useMemo, useState } from 'react';
import { Bundle, LocalScore, scoreKey } from '../lib/store';

type Filter = 'all' | 'todo' | 'done';

export default function JudgeList({
  bundle, judgeId, judgeName, scores, noms, pendingCount, online, onOpen, onSync, onLogout,
}: {
  bundle: Bundle;
  judgeId: number;
  judgeName: string;
  noms: Set<number>;
  scores: Map<string, LocalScore>;
  pendingCount: number;
  online: boolean;
  onOpen: (index: number) => void;
  onSync: () => void;
  onLogout: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('all');

  const rows = useMemo(() => bundle.students.map((s, i) => {
    const marks = s.artworks.map((a) => {
      const sc = scores.get(scoreKey(judgeId, bundle.round, a.artworkId));
      if (!a.isPresent) {
        // 미제출 슬롯에 심사위원이 F를 눌러 둔 경우 그것을 보여준다.
        return sc?.isFinal
          ? { seq: a.seq, state: 'absent' as const, label: sc.grade }
          : { seq: a.seq, state: 'absent' as const, label: '—' };
      }
      return sc?.isFinal
        ? { seq: a.seq, state: 'done' as const, label: sc.grade }
        : { seq: a.seq, state: 'none' as const, label: '—' };
    });
    const need = marks.filter((m) => m.state !== 'absent').length;
    const got = marks.filter((m) => m.state === 'done').length;
    return { index: i, student: s, marks, complete: need > 0 && got === need, need, got };
  }), [bundle, scores]);

  const done = rows.filter((r) => r.complete).length;
  const shown = rows.filter((r) =>
    filter === 'all' ? true : filter === 'done' ? r.complete : !r.complete
  );

  const prevOf = (studentId: number) => {
    const g = bundle.previousGrades.filter((p) => p.studentId === studentId);
    if (!g.length) return null;
    const byRound = new Map<number, string[]>();
    for (const p of g) byRound.set(p.round, [...(byRound.get(p.round) ?? []), p.grade]);
    return [...byRound.entries()].map(([r, gs]) => `${r}차 ${gs.join(' ')}`).join(' · ');
  };

  const tone = pendingCount > 0 ? 'warn' : 'ok';

  return (
    <div className="shell">
      <header className="band-top">
        <div className="top-row">
          <div className="who">
            <strong>{bundle.round}차 심사</strong>
            <span>{judgeName}</span>
          </div>
          <div className="counter">{done} / {bundle.students.length} 완료</div>
          <button className="icon-btn" onClick={onLogout}>로그아웃</button>
        </div>
      </header>

      <main className="band-mid">
        <div className="status-bar" data-tone={tone}>
          {pendingCount > 0 ? (
            <>
              아직 서버에 올라가지 않은 점수 {pendingCount}건이 있습니다.
              {online
                ? <> <button className="icon-btn" style={{ marginLeft: 8 }} onClick={onSync}>지금 보내기</button></>
                : ' 인터넷에 연결되면 자동으로 올라갑니다.'}
            </>
          ) : (
            <>자료 {bundle.students.length}명 준비됨 · {new Date(bundle.fetchedAt).toLocaleString('ko-KR', {
              month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
            })} 기준</>
          )}
          <div className="bar"><i style={{ width: `${(done / Math.max(rows.length, 1)) * 100}%` }} /></div>
        </div>

        {/*
          세 버튼에 모두 숫자를 붙인다.
          하나에만 숫자가 있으면 그 숫자가 무엇을 세는지 헷갈리고,
          순회 중에는 남은 인원과 끝낸 인원을 동시에 보고 싶어진다.
        */}
        <div className="filters">
          {([
            ['all',  '전체',   rows.length],
            ['todo', '미완료', rows.length - done],
            ['done', '완료',   done],
          ] as const).map(([k, label, n]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)}>
              {label}<b>{n}</b>
            </button>
          ))}
        </div>

        {shown.length === 0 && (
          <p style={{ color: 'var(--muted)', padding: '32px 0', textAlign: 'center' }}>
            {filter === 'todo' ? '남은 학생이 없습니다.' : '해당하는 학생이 없습니다.'}
          </p>
        )}

        {shown.map((r) => {
          const prev = prevOf(r.student.studentId);
          return (
            <button key={r.student.studentId} className="row" onClick={() => onOpen(r.index)}>
              <span className="no">{r.index + 1}</span>
              <span className="name">
                <b>{r.student.name}</b>
                {noms.has(r.student.studentId) && <span className="nom-dot" title="우수작 후보">우수작</span>}
                <em>{r.student.sourceTitle ?? '원작 미기재'}</em>
                {prev && <span className="prev">{prev}</span>}
              </span>
              <span className="marks">
                {r.marks.map((m) => (
                  <i key={m.seq} data-state={m.state}>{m.label}</i>
                ))}
              </span>
            </button>
          );
        })}
      </main>
    </div>
  );
}
