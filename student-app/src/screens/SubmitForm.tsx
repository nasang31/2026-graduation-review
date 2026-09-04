import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Artwork, Submission, carryOver, fetchSubmission, loadSnapshot,
  saveSnapshot, saveSubmission, submit, unsubmit,
} from '../lib/api';
import ArtworkForm from '../components/ArtworkForm';
import Results from './Results';

const blank = (seq: number): Artwork => ({
  seq, title: null, field: null, overview: null, keywords: [null, null, null, null, null],
  content: null, sizeW: null, sizeH: null, sizeD: null, material: null,
  imagePath: null, imageUrl: null, isPresent: false,
});

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export default function SubmitForm({ name, onLogout }: { name: string; onLogout: () => void }) {
  const [round, setRound] = useState(1);
  const [closed, setClosed] = useState(false);
  const [sub, setSub] = useState<Submission | null>(null);
  const [artworks, setArtworks] = useState<Artwork[]>([blank(1), blank(2), blank(3)]);
  const [save, setSave] = useState<SaveState>('idle');
  const [snapshot, setSnapshot] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<null | {
    missing: string[]; stale: string[]; dupField: boolean; empty: number[];
  }>(null);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [tab, setTab] = useState<'submit' | 'results'>('submit');

  const timer = useRef<number | null>(null);
  const dirty = useRef(false);

  const locked = closed && !sub?.unlockedAt;
  const readOnly = locked || !!sub?.isSubmitted;

  const load = useCallback(async () => {
    const r = await fetchSubmission();
    setRound(r.round);
    setClosed(r.closed);
    setSub(r.submission);
    setSnapshot(loadSnapshot(r.round));
    if (r.submission) {
      const bySeq = new Map(r.submission.artworks.map((a) => [a.seq, a]));
      setArtworks([1, 2, 3].map((s) => {
        const a = bySeq.get(s);
        return a ? { ...blank(s), ...a, keywords: pad(a.keywords) } : blank(s);
      }));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /** 자동 저장. 학생이 저장 버튼을 찾아 누르게 하지 않는다. */
  const queueSave = useCallback((next: Partial<Submission>, nextArt: Artwork[]) => {
    dirty.current = true;
    setSave('saving');
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      try {
        await saveSubmission({
          sourceTitle: next.sourceTitle ?? sub?.sourceTitle ?? null,
          sourceAuthor: next.sourceAuthor ?? sub?.sourceAuthor ?? null,
          sourceSynopsis: next.sourceSynopsis ?? sub?.sourceSynopsis ?? null,
          artworks: nextArt.map((a) => ({
            seq: a.seq, title: a.title, field: a.field, overview: a.overview,
            keywords: a.keywords, content: a.content,
            sizeW: a.sizeW, sizeH: a.sizeH, sizeD: a.sizeD, material: a.material,
          })),
        });
        dirty.current = false;
        setSave('saved');
      } catch (e: any) {
        setSave('error');
        setError(e.message);
      }
    }, 1200);
  }, [sub]);

  /** 창을 닫으려 할 때 저장이 안 끝났으면 잡는다. */
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  function patchSource(patch: Partial<Submission>) {
    setSub((s) => (s ? { ...s, ...patch } : s));
    queueSave(patch, artworks);
  }

  function patchArtwork(i: number, patch: Partial<Artwork>) {
    const next = artworks.map((a, j) => (j === i ? { ...a, ...patch } : a));
    setArtworks(next);
    queueSave({}, next);
  }

  /** 가져온 값 그대로인지. 학생이 한 글자라도 고치면 표시가 사라진다. */
  const carried = useCallback((key: string) => {
    const snap = snapshot[key];
    if (!snap) return false;
    const [seqStr, field] = key.split('.');
    const now = seqStr === 'src'
      ? (sub as any)?.[field] ?? ''
      : (artworks[Number(seqStr) - 1] as any)?.[field] ?? '';
    return String(now ?? '') === snap;
  }, [snapshot, sub, artworks]);

  async function doCarryOver() {
    try {
      const r = await carryOver();
      await load();
      const fresh = await fetchSubmission();
      const snap: Record<string, string> = {};
      const s = fresh.submission;
      if (s) {
        for (const f of ['sourceTitle', 'sourceAuthor', 'sourceSynopsis'] as const) {
          if (s[f]) snap[`src.${f}`] = String(s[f]);
        }
        for (const a of s.artworks) {
          for (const f of ['title', 'field', 'overview', 'content'] as const) {
            if (a[f]) snap[`${a.seq}.${f}`] = String(a[f]);
          }
        }
      }
      saveSnapshot(fresh.round, snap);
      setSnapshot(snap);
      setFlash(`${r.from}차 내용을 불러왔습니다. 사진은 새로 올려 주세요.`);
    } catch (e: any) {
      setError(e.message);
    }
  }

  /** 제출 직전 점검. 필수만 막고 나머지는 알리기만 한다. */
  function openConfirm() {
    const a1 = artworks[0];
    const missing: string[] = [];
    if (!sub?.sourceTitle) missing.push('원작 텍스트명');
    if (!sub?.sourceAuthor) missing.push('작가명');
    if (!a1.title) missing.push('작품1 작품명');
    if (!a1.field) missing.push('작품1 작업분야');
    if (!a1.content) missing.push('작품1 작업내용 및 목적');
    if (!a1.imagePath) missing.push('작품1 대표 이미지');

    const labels: Record<string, string> = {
      sourceTitle: '원작 텍스트명', sourceAuthor: '작가명', sourceSynopsis: '줄거리',
      title: '작품명', field: '작업분야', overview: '작업개요', content: '작업내용 및 목적',
    };
    const stale = Object.keys(snapshot).filter(carried).map((key) => {
      const [seqStr, f] = key.split('.');
      return seqStr === 'src' ? labels[f] : `작품${seqStr} ${labels[f]}`;
    });

    const used = artworks.map((a) => a.field).filter(Boolean);
    const dupField = new Set(used).size !== used.length;

    /**
     * 비어 있는 작품 칸.
     *
     * 원칙은 세 작품 모두 제출이다. 다만 사정이 있어 못 내는 경우까지
     * 시스템이 막지는 않는다. 대신 그냥 지나가게 두지도 않는다.
     * 빈 칸이 있으면 제출 직전에 한 번 짚어 준다.
     * 몰라서 비운 것과 알고 비운 것은 다르다.
     */
    const empty = artworks
      .map((a, i) => (a.title && a.imagePath ? null : i + 1))
      .filter((n): n is number => n !== null && n !== 1);

    setConfirm({ missing, stale, dupField, empty });
  }

  async function doSubmit() {
    try {
      await submit();
      setConfirm(null);
      await load();
      setFlash('제출했습니다. 제출 기간 안에는 언제든 다시 수정할 수 있습니다.');
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function doUnsubmit() {
    await unsubmit();
    await load();
    setFlash(null);
  }

  const filled = useMemo(() => artworks.map((a) => !!(a.title && a.imagePath)), [artworks]);

  if (!sub) return <div className="wrap"><p style={{ padding: 40, color: 'var(--muted)' }}>불러오는 중</p></div>;

  return (
    <>
      <header className="masthead">
        <div className="inner">
          <h1>졸업작품 제출</h1>
          <span className="round">{round}차</span>
          <div className="spacer" />
          <span className="me">{name}</span>
          <button className="ghost-btn" onClick={onLogout}>로그아웃</button>
        </div>
        <div className="maintabs" role="tablist">
          <button role="tab" aria-selected={tab === 'submit'} onClick={() => setTab('submit')}>제출</button>
          <button role="tab" aria-selected={tab === 'results'} onClick={() => setTab('results')}>내 점수</button>
        </div>
      </header>

      <div className="wrap">
        {tab === 'results' && <Results />}

        <div style={{ display: tab === 'submit' ? undefined : 'none' }}>
        {error && <div className="banner" data-tone="lock"><b>{error}</b></div>}
        {flash && <div className="banner" data-tone="ok">{flash}</div>}

        {locked && (
          <div className="banner" data-tone="lock">
            <b>제출이 마감되었습니다.</b> 내용을 볼 수는 있지만 고칠 수 없습니다.
            수정이 필요하면 학과 사무실로 문의하세요.
          </div>
        )}

        {!locked && sub.isSubmitted && (
          <div className="banner" data-tone="ok">
            <b>제출 완료</b> · {sub.submittedAt && new Date(sub.submittedAt).toLocaleString('ko-KR')}
            <br />마감 전까지는 제출을 취소하고 다시 고칠 수 있습니다.
          </div>
        )}

        {!readOnly && round > 1 && (
          <div className="banner" data-tone="brass">
            <b>{round - 1}차에 쓴 내용을 가져올 수 있습니다.</b> 글은 복사되고 사진은 복사되지 않습니다.
            <div style={{ marginTop: 10 }}>
              <button className="ghost-btn" onClick={doCarryOver}>{round - 1}차 내용 불러오기</button>
            </div>
          </div>
        )}

        <section className="section">
          <h2>원작</h2>

          <div className="field" data-carried={carried('src.sourceTitle')}>
            <label htmlFor="st">원작 텍스트명<span className="req">*</span>
              <span className="carried-mark">이전 회차에서 가져옴</span></label>
            <input id="st" type="text" disabled={readOnly} value={sub.sourceTitle ?? ''}
                   onChange={(e) => patchSource({ sourceTitle: e.target.value })} />
          </div>

          <div className="field" data-carried={carried('src.sourceAuthor')}>
            <label htmlFor="sa">작가명<span className="req">*</span>
              <span className="carried-mark">이전 회차에서 가져옴</span></label>
            <input id="sa" type="text" disabled={readOnly} value={sub.sourceAuthor ?? ''}
                   onChange={(e) => patchSource({ sourceAuthor: e.target.value })} />
          </div>

          <div className="field" data-carried={carried('src.sourceSynopsis')}>
            <label htmlFor="ss">줄거리
              <span className="carried-mark">이전 회차에서 가져옴</span></label>
            <textarea id="ss" disabled={readOnly} value={sub.sourceSynopsis ?? ''}
                      onChange={(e) => patchSource({ sourceSynopsis: e.target.value })} />
          </div>
        </section>

        {/*
          작품 셋을 세로로 이어 놓는다.
          탭으로 나누면 작품2가 있다는 것 자체를 못 보고 넘어가는 학생이 생긴다.
          스크롤하다 자연스럽게 만나게 하는 편이 확실하다.
          동시에 세 폼이 각자 존재하게 되므로 한쪽 사진이 다른 쪽에 비치는 일도 없다.
        */}
        {[0, 1, 2].map((i) => (
          <section className="worksection" key={i}>
            <div className="worksection-head">
              <span className="no">{i + 1}</span>
              <h2>작품 {i + 1}</h2>
              {filled[i] && <span className="state">작성됨</span>}
            </div>

            <ArtworkForm
              seq={i + 1}
              value={artworks[i]}
              locked={readOnly}
              required
              carried={carried}
              onChange={(p) => patchArtwork(i, p)}
            />
          </section>
        ))}
        </div>
      </div>

      <div className="actionbar" style={{ display: tab === 'submit' ? undefined : 'none' }}>
        <div className="inner">
          <span className={`state ${save}`}>
            {readOnly ? '' :
              save === 'saving' ? '저장 중' :
              save === 'saved' ? '저장됨' :
              save === 'error' ? '저장하지 못했습니다' :
              '입력하면 자동으로 저장됩니다'}
          </span>
          {!locked && (sub.isSubmitted
            ? <button className="primary danger" onClick={doUnsubmit}>제출 취소하고 수정</button>
            : <button className="primary" onClick={openConfirm}>제출하기</button>)}
        </div>
      </div>

      {confirm && (
        <div className="overlay" onClick={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="modal">
            {confirm.missing.length > 0 ? (
              <>
                <h3>아직 제출할 수 없습니다</h3>
                <p>다음 항목을 채워 주세요.</p>
                <ul>{confirm.missing.map((m) => <li key={m}>{m}</li>)}</ul>
                <div className="row">
                  <button className="primary" onClick={() => setConfirm(null)}>돌아가서 채우기</button>
                </div>
              </>
            ) : (
              <>
                <h3>{round}차 제출을 확정합니다</h3>
                <p>마감 전까지는 취소하고 다시 고칠 수 있습니다.</p>

                {confirm.stale.length > 0 && (
                  <div className="note">
                    <b>이전 회차에서 가져온 뒤 고치지 않은 항목이 있습니다.</b>
                    <ul style={{ margin: '8px 0 0' }}>
                      {confirm.stale.map((s) => <li key={s}>{s}</li>)}
                    </ul>
                  </div>
                )}

                {confirm.empty.length > 0 && (
                  <div className="note">
                    <b>작품 {confirm.empty.join('·')}이(가) 비어 있습니다.</b>
                    <br />작품은 세 개를 내는 것이 원칙입니다. 아직 작성 중이라면 돌아가서 채워 주세요.
                  </div>
                )}

                {confirm.dupField && (
                  <div className="note">
                    작업분야가 겹치는 작품이 있습니다. 그대로 제출해도 됩니다.
                  </div>
                )}

                <div className="row">
                  <button className="ghost-btn" onClick={() => setConfirm(null)}>돌아가기</button>
                  <button className="primary" onClick={doSubmit}>제출하기</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

const pad = (k: (string | null)[] | null | undefined) => {
  const out = [...(k ?? [])];
  while (out.length < 5) out.push(null);
  return out.slice(0, 5);
};
