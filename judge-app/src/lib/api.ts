import {
  Bundle, LocalScore, LocalNomination,
  STORE_META, STORE_IMAGES, STORE_SCORES, STORE_NOMS,
  get, put, del, saveBundle, dropOtherRounds, loadScores, pendingScores,
  markUploaded, scoreKey,
  loadNominations, pendingNominations, markNomsUploaded, nomKey,
} from './store';

const API = (import.meta as any).env?.VITE_API_BASE ?? '/api';

export const getToken = () => get<string>(STORE_META, 'token');
export const setToken = (t: string) => put(STORE_META, 'token', t);
export const getJudge = () => get<{ id: number; name: string; round: number }>(STORE_META, 'judge');

async function call(path: string, init: RequestInit = {}) {
  const token = await getToken();
  const res = await fetch(API + path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Display-Mode': window.matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser',
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? '요청에 실패했습니다.'), { status: res.status, body });
  return body;
}

export async function login(loginId: string, password: string) {
  const r = await call('/auth/login/judge', {
    method: 'POST',
    body: JSON.stringify({ loginId, password }),
  });
  await setToken(r.token);
  await put(STORE_META, 'judge', { id: r.id, name: r.name, round: r.round });
  return r as { id: number; name: string; round: number };
}

/**
 * 자료 수신.
 * 버튼이 없다. 화면이 열리면 이 함수가 돈다 (v5 §4-1).
 * 실패해도 조용히 넘어간다. 기기에 이전 자료가 있으면 그것으로 심사가 진행된다.
 */
export async function fetchBundle(onProgress?: (done: number, total: number) => void): Promise<Bundle> {
  const b: Bundle = await call('/judge/bundle');
  await saveBundle(b);
  await dropOtherRounds(b.round);
  await reconcile(b);
  // 이미지는 별도로 받아 blob으로 저장한다.
  // 지하에서는 원격 URL이 열리지 않으므로 실물 파일이 기기에 있어야 한다.
  const paths = b.students.flatMap((s) => s.artworks.map((a) => a.imagePath).filter(Boolean) as string[]);
  let done = 0;
  for (const p of paths) {
    try {
      if (!(await get<Blob>(STORE_IMAGES, p))) {
        // 서버가 완성된 공개 주소를 내려준다. 여기서 조립하지 않는다.
        const res = await fetch(p);
        if (res.ok) await put(STORE_IMAGES, p, await res.blob());
      }
    } catch {
      // 이미지 한 장 실패는 심사를 막지 않는다. 실물을 보고 심사하기 때문이다.
    }
    onProgress?.(++done, paths.length);
  }
  return b;
}

/**
 * 관리자가 서버에서 지운 점수를 기기에서도 푼다.
 *
 * 확정한 등급은 기기에서 잠긴다. 관리자가 서버 점수만 지우면
 * 태블릿은 여전히 잠긴 채라 심사위원이 다시 매길 수 없다.
 * 작년에 점수를 못 고쳐 데이터베이스를 직접 열었던 일이 이 지점이다.
 *
 * 지우는 대상은 **이미 서버로 올라간 점수뿐**이다.
 * 아직 전송되지 않은 점수는 서버에 없는 것이 당연하므로 건드리지 않는다.
 * 이 구분을 놓치면 오프라인에서 매긴 점수가 통째로 날아간다.
 */
async function reconcile(b: Bundle) {
  const judge = await getJudge();
  if (!judge) return;
  const onServer = new Set(b.myScores.map((s) => s.artworkId));
  for (const local of await loadScores(judge.id, b.round)) {
    if (local.uploaded && !onServer.has(local.artworkId)) {
      await del(STORE_SCORES, scoreKey(judge.id, b.round, local.artworkId));
    }
  }

  // 우수작 후보도 서버 쪽을 기준으로 맞춘다. 이미 올린 것만 손댄다.
  const nomsOnServer = new Set(b.myNominations ?? []);
  for (const local of await loadNominations(judge.id, b.round)) {
    if (local.uploaded && local.nominated !== nomsOnServer.has(local.studentId)) {
      await del(STORE_NOMS, nomKey(judge.id, b.round, local.studentId));
    }
  }
}

export async function imageUrl(path: string | null): Promise<string | null> {
  if (!path) return null;
  const blob = await get<Blob>(STORE_IMAGES, path);
  return blob ? URL.createObjectURL(blob) : null;
}

export async function startJudging(startedAt: string) {
  return call('/judge/start', { method: 'POST', body: JSON.stringify({ startedAt }) });
}

/**
 * 미전송 점수를 서버로 올린다.
 *
 * 연결이 있을 때마다 부르면 된다. 여러 번 불러도 안전하다.
 * accepted에 담겨 돌아온 것만 업로드 완료로 표시한다.
 * 나머지는 기기에 그대로 남아 다음 기회에 다시 올라간다.
 */
export async function sync(): Promise<{ sent: number; left: number; error?: string }> {
  const judge = await getJudge();
  if (!judge) return { sent: 0, left: 0 };

  // 지금 로그인한 심사위원 몫만 보낸다.
  // 다른 심사위원이 남긴 미전송 점수는 그 사람이 다시 로그인할 때 올라간다.
  const pending = await pendingScores(judge.id);
  const pendingNoms = await pendingNominations(judge.id);
  if (!pending.length && !pendingNoms.length) return { sent: 0, left: 0 };

  const round = pending[0]?.round ?? pendingNoms[0].round;
  const batch = pending.filter((p) => p.round === round);
  const nomBatch = pendingNoms.filter((n) => n.round === round);
  const startedAt = await get<string>(STORE_META, `startedAt:${judge.id}:${round}`);

  try {
    const r = await call('/judge/sync', {
      method: 'POST',
      body: JSON.stringify({
        startedAt: startedAt ?? null,
        scores: batch.map((s: LocalScore) => ({
          artworkId: s.artworkId,
          grade: s.grade,
          isFinal: s.isFinal,
          savedAt: s.savedAt,
        })),
        nominations: nomBatch.map((n: LocalNomination) => ({
          studentId: n.studentId,
          nominated: n.nominated,
          savedAt: n.savedAt,
        })),
      }),
    });
    await markUploaded(judge.id, round, r.accepted ?? []);
    // 후보는 서버가 통째로 받았거나 아니거나다. 부분 실패가 없다.
    if (typeof r.nominations === 'number') {
      await markNomsUploaded(judge.id, round, nomBatch.map((n: LocalNomination) => n.studentId));
    }
    const left = (await pendingScores(judge.id)).length + (await pendingNominations(judge.id)).length;
    return { sent: (r.accepted ?? []).length, left };
  } catch (e: any) {
    // keepLocalData가 붙은 오류는 데이터를 버리라는 뜻이 아니다.
    // 재로그인이나 관리자 확인이 필요할 뿐 점수는 그대로 둔다.
    return { sent: 0, left: pending.length, error: e.message };
  }
}

/**
 * 로그아웃.
 *
 * 지우는 것은 로그인 정보와 '심사 시작' 기록뿐이다.
 * 점수와 회차 자료는 그대로 둔다.
 *
 * 이유가 둘 있다.
 * 하나는 미전송 점수를 지우면 오프라인에서 매긴 것이 통째로 날아가기 때문이다 (v5 §4-6).
 * 다른 하나는 심사위원 계정마다 점수가 따로 저장되어 있어
 * 다시 로그인하면 본인 것만 정확히 되살아나기 때문이다.
 *
 * 그래서 태블릿 한 대로 여러 심사위원이 번갈아 써도 서로 섞이지 않는다.
 */
export async function logout() {
  await del(STORE_META, 'token');
  await del(STORE_META, 'judge');
  // 심사 시작 기록은 지우지 않는다. 심사위원별·회차별로 남아 있어야
  // 태블릿을 잠시 넘겼다 돌아와도 다시 시작 화면을 보지 않는다.
}

/** 로그아웃해도 안전한지 확인한다. 미전송 점수가 있으면 알린다. */
export async function unsentCount(): Promise<number> {
  return (await pendingScores()).length + (await pendingNominations()).length;
}

export async function isOnline(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    const res = await fetch(API + '/health', { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}
