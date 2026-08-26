import { useEffect, useMemo, useState } from 'react';
import { Bundle, LocalScore, Student, saveScore, scoreKey } from '../lib/store';
import { imageUrl } from '../lib/api';
import GradeGrid, { Grade } from '../components/GradeGrid';

type Props = {
  bundle: Bundle;
  judgeId: number;
  index: number;
  scores: Map<string, LocalScore>;
  nominated: boolean;
  nominateCount: number;
  onNominate: (studentId: number, on: boolean) => void;
  onScored: () => void;
  onMove: (index: number) => void;
  onList: () => void;
};

const mm = (n: number | null) => (n == null ? null : n.toLocaleString());

export default function ScoreScreen({
  bundle, judgeId, index, scores, nominated, nominateCount, onNominate, onScored, onMove, onList,
}: Props) {
  const student: Student = bundle.students[index];

  /**
   * 작품 1·2·3을 항상 모두 띄운다.
   * 미제출 작품을 숨기면 심사위원이 화면이 잘못된 줄 알거나
   * 몇 개를 낸 학생인지 알 수 없다. 자리를 비워두고 누를 수 없게 막는다.
   * 채점은 시스템이 0점으로 처리하므로 심사위원이 F를 누를 일은 없다.
   */
  const tabs = useMemo(() => {
    const bySeq = new Map(student.artworks.map((a) => [a.seq, a]));
    return [1, 2, 3].map((seq) => bySeq.get(seq) ?? null);
  }, [student]);

  const firstPresent = tabs.findIndex((a) => a?.isPresent);
  const [tab, setTab] = useState(Math.max(firstPresent, 0));
  const artwork = tabs[tab];
  /**
   * 제출되지 않은 작품 슬롯.
   *
   * 자동으로 0점 처리되므로 심사위원이 아무것도 누르지 않아도 집계는 맞는다.
   * 다만 누르고 싶을 때 누를 수 있어야 한다. 심사위원이 현장에서
   * '이 학생은 작품이 둘뿐이다'를 눈으로 확인한 사실과
   * 시스템이 그냥 비어 있는 것은 다른 이야기다.
   * F만 열어 둔다. F는 0점이라 집계와 정확히 일치한다.
   */
  const absent = !!artwork && !artwork.isPresent;

  const saved = artwork ? scores.get(scoreKey(judgeId, bundle.round, artwork.artworkId)) : undefined;
  const [pick, setPick] = useState<Grade | null>(null);
  /**
   * 수정 중인가.
   *
   * 이 상태를 따로 두지 않으면 `수정`을 눌러도 화면이 안 풀린다.
   * 저장된 등급을 그대로 다시 고른 것이 '변경 없음'으로 읽혀
   * 잠금이 유지되기 때문이다. 작년에 심사 도중 점수를 못 고쳐
   * 데이터베이스를 직접 열었던 문제가 이 구조에서 나왔다.
   * 잠금은 '값이 달라졌는가'가 아니라 '수정을 시작했는가'로 판단한다.
   */
  const [editing, setEditing] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);   // 크게 볼 때
  const [shot, setShot] = useState<string | null>(null);     // 본문에 바로 거는 사진
  const [hint, setHint] = useState(false);
  const [leaveTo, setLeaveTo] = useState<null | (() => void)>(null);

  // 학생이 바뀌면 제출된 첫 작품으로. 회전으로는 초기화되지 않는다.
  useEffect(() => { setTab(Math.max(firstPresent, 0)); }, [index, firstPresent]);
  useEffect(() => { setPick(null); setEditing(false); }, [index, tab]);

  const held = editing || (pick !== null && pick !== saved?.grade);
  const locked = !!saved?.isFinal && !editing;
  /** 확정하지 않고 떠나면 잃는 것이 있는가 */
  const unsaved = pick !== null && pick !== saved?.grade;

  /**
   * 사진을 본문에 바로 건다.
   *
   * 버튼을 눌러 열게 하지 않는다. 어차피 스크롤로 훑어보는 화면이고
   * 실물 앞에서 한 손으로 드는 상황에서는 탭 한 번도 부담이다.
   * 기기에 저장된 blob을 주소로 바꿔 쓰므로 인터넷이 없어도 뜬다.
   *
   * 만든 주소는 화면을 떠날 때 반드시 되돌려준다.
   * 90장을 훑는 동안 쌓이면 메모리가 늘어나고 오래 쓸수록 느려진다.
   */
  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    (async () => {
      url = await imageUrl(artwork?.imagePath ?? null);
      if (alive) setShot(url); else if (url) URL.revokeObjectURL(url);
    })();
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
      setShot(null);
    };
  }, [artwork?.imagePath]);

  async function confirm() {
    if (!pick || !artwork) return;
    await saveScore({
      judgeId,
      artworkId: artwork.artworkId,
      round: bundle.round,
      grade: pick,
      isFinal: true,
      savedAt: new Date().toISOString(),   // 확정을 누른 시각. 전송 시각이 아니다
      uploaded: false,
    });
    setPick(null);
    setEditing(false);
    onScored();
  }

  /** 확정하지 않은 선택을 두고 떠나려 할 때 한 번 잡는다. 순회 중 흔한 사고다. */
  function guard(go: () => void) {
    if (unsaved) setLeaveTo(() => go);
    else { setEditing(false); go(); }
  }

  const prev = bundle.previousGrades
    .filter((p) => p.studentId === student.studentId && p.seq === artwork?.seq)
    .map((p) => `${p.round}차 ${p.grade}`)
    .join(' · ');

  return (
    <div className="shell">
      <header className="band-top">
        <div className="top-row">
          <button className="icon-btn" onClick={() => guard(onList)}>목록</button>
          <div className="who">
            <strong>{student.name}</strong>
            <span>{student.studentNo}</span>
            <div className="source">
              {student.sourceTitle ?? '원작 미기재'}
              {student.sourceAuthor ? ` · ${student.sourceAuthor}` : ''}
            </div>
          </div>
          <div className="counter">{index + 1} / {bundle.students.length}</div>
        </div>

        {/*
          우수작 후보.

          채점하는 중에, 그 학생을 보면서 누른다.
          점수와 별개다. 우수작은 협의로 정해지고 3등이 뽑히기도 한다.
          그래서 이 표시는 집계에 어떤 영향도 주지 않는다.
          '논의 대상'이라고 적어 두는 것뿐이다.
        */}
        <div className="top-row">
          <button
            className="nominate"
            type="button"
            aria-pressed={nominated}
            onClick={() => onNominate(student.studentId, !nominated)}
          >
            {nominated ? '우수작 후보 ✓' : '우수작 후보'}
          </button>
          <span className="nominate-count">{nominateCount}명 선정</span>
        </div>

        <div className="top-row">
          <div className="tabs" role="tablist">
            {tabs.map((a, i) => {
              const gone = !a?.isPresent;
              const s = a ? scores.get(scoreKey(judgeId, bundle.round, a.artworkId)) : undefined;
              return (
                <button
                  key={i}
                  className="tab"
                  role="tab"
                  aria-selected={i === tab}
                  data-absent={gone}
                  onClick={() => guard(() => setTab(i))}
                >
                  작품 {i + 1}
                  {gone ? <span className="absent-mark">{s?.isFinal ? 'F 기록됨' : '미제출'}</span>
                    : s?.isFinal ? <span className="dot done" /> : null}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="band-mid">
        {!artwork || absent ? (
          <div className="gate" style={{ paddingTop: 40 }}>
            <h2>작품 {tab + 1}은 제출되지 않았습니다</h2>
            <p>
              누르지 않아도 0점으로 집계됩니다.<br />
              현장에서 작품이 없는 것을 확인하셨다면 아래에서 F를 기록해 두실 수 있습니다.
            </p>
          </div>
        ) : (
          <>
            <div className="field">
              <h2 className="artwork-title">{artwork.title}</h2>
              {artwork.field && <span className="field-tag">{artwork.field}</span>}
            </div>

            {artwork.overview && (
              <div className="field">
                <div className="field-label">작업개요</div>
                <p>{artwork.overview}</p>
              </div>
            )}

            {artwork.keywords.length > 0 && (
              <div className="field">
                <div className="field-label">키워드</div>
                <div className="keywords">
                  {artwork.keywords.map((k, i) => <span key={i}>{k}</span>)}
                </div>
              </div>
            )}

            {artwork.content && (
              <div className="field">
                <div className="field-label">작업내용 및 목적</div>
                <p className="body-text">{artwork.content}</p>
              </div>
            )}

            <div className="field">
              <div className="field-label">규격 · 재료</div>
              <div className="spec">
                {(artwork.sizeW || artwork.sizeH || artwork.sizeD) && (
                  <span>
                    <b>{mm(artwork.sizeW) ?? '—'}</b> × <b>{mm(artwork.sizeH) ?? '—'}</b> × <b>{mm(artwork.sizeD) ?? '—'}</b> mm
                  </span>
                )}
                {artwork.material && <span><b>{artwork.material}</b></span>}
              </div>
            </div>

            <div className="field">
              <div className="field-label">대표 이미지</div>
              {!artwork.imagePath ? (
                <p style={{ color: 'var(--muted)' }}>제출된 사진이 없습니다.</p>
              ) : shot ? (
                // 누르면 화면 가득 채워 본다. 세부를 볼 때 쓴다.
                <button className="shot" onClick={() => setPhoto(shot)}>
                  <img src={shot} alt={`${artwork.title ?? ''} 대표 이미지`} />
                </button>
              ) : (
                <div className="shot-loading">사진을 불러오는 중</div>
              )}
            </div>

            {prev && <p className="prev" style={{ marginTop: 14, color: 'var(--muted)', fontSize: '.82em' }}>
              내가 준 등급 — {prev}
            </p>}
          </>
        )}
      </main>

      <footer className="band-bot">
        <GradeGrid
          selected={pick ?? (saved?.grade as Grade) ?? null}
          locked={locked}
          held={held}
          onlyFail={absent}
          onSelect={(g) => { setPick(g); setHint(false); }}
        />

        {/*
          비활성 버튼을 두지 않는다.
          눌러도 아무 반응이 없으면 손이 닿았는지조차 알 수 없다.
          현장에서 이것이 곧 '고장난 화면'으로 읽힌다.
          선택이 없으면 눌렸다는 표시와 함께 무엇을 해야 하는지 알린다.
        */}
        <button
          className="confirm"
          type="button"
          data-mode={locked ? 'edit' : pick ? 'save' : 'idle'}
          onClick={() => {
            if (!artwork) return;
            if (locked) { setEditing(true); setPick((saved?.grade as Grade) ?? null); return; }
            if (!pick) { setHint(true); setTimeout(() => setHint(false), 1800); return; }
            confirm();
          }}
        >
          {locked ? '수정'
            : pick ? `${pick} 확정`
            : hint ? '위에서 등급을 먼저 누르세요'
            : absent ? 'F만 기록할 수 있습니다'
            : '등급을 선택하세요'}
        </button>

        <div className="save-state">
          {unsaved ? <span className="unsaved">저장 안 됨</span>
            : editing ? <span className="unsaved">수정 중</span>
            : saved?.isFinal ? <span className="saved">
                저장됨 · {new Date(saved.savedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}
                {!saved.uploaded && ' · 미전송'}
              </span>
            : <span style={{ color: 'var(--muted)' }}>미채점</span>}
          <div className="nav">
            <button disabled={index === 0} onClick={() => guard(() => onMove(index - 1))}>이전</button>
            <button disabled={index === bundle.students.length - 1} onClick={() => guard(() => onMove(index + 1))}>다음</button>
          </div>
        </div>
      </footer>

      {photo && (
        <div className="viewer" onClick={() => setPhoto(null)}>
          <img src={photo} alt={`${artwork?.title ?? ''} 사진`} />
          <button onClick={() => setPhoto(null)}>닫기</button>
        </div>
      )}

      {leaveTo && (
        <div className="sheet">
          <div>
            <h3>등급을 확정하지 않았습니다</h3>
            <p>{pick}를 선택했지만 아직 저장되지 않았습니다.</p>
            <div className="actions">
              <button className="hot" onClick={async () => { await confirm(); const go = leaveTo; setLeaveTo(null); go(); }}>
                확정하고 이동
              </button>
              <button onClick={() => { setPick(null); setEditing(false); const go = leaveTo; setLeaveTo(null); go(); }}>
                선택 취소하고 이동
              </button>
              <button onClick={() => setLeaveTo(null)}>취소</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
