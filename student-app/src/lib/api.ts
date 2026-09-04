const API = (import.meta as any).env?.VITE_API_BASE ?? '/api';

const TOKEN = 'student-token';
export const getToken = () => localStorage.getItem(TOKEN);
export const setToken = (t: string) => localStorage.setItem(TOKEN, t);
export const clearToken = () => localStorage.removeItem(TOKEN);

export type Artwork = {
  seq: number;
  title: string | null;
  field: string | null;
  overview: string | null;
  keywords: (string | null)[];
  content: string | null;
  sizeW: number | null;
  sizeH: number | null;
  sizeD: number | null;
  material: string | null;
  imagePath: string | null;
  /** 서버가 완성해 내려주는 공개 주소. 이미 올린 사진을 다시 보여줄 때 쓴다. */
  imageUrl: string | null;
  isPresent: boolean;
};

export type Submission = {
  id: number;
  round: number;
  sourceTitle: string | null;
  sourceAuthor: string | null;
  sourceSynopsis: string | null;
  isSubmitted: boolean;
  submittedAt: string | null;
  unlockedAt: string | null;
  artworks: Artwork[];
};

async function call(path: string, init: RequestInit = {}) {
  const token = getToken();
  const res = await fetch(API + path, {
    ...init,
    headers: {
      ...(init.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? '요청에 실패했습니다.'), { status: res.status, body });
  return body;
}

export async function login(studentNo: string, password: string) {
  const r = await call('/auth/login/student', {
    method: 'POST',
    body: JSON.stringify({ studentNo, password }),
  });
  setToken(r.token);
  return r as { name: string; mustChangePassword: boolean; round: number };
}

export const changePassword = (current: string, next: string) =>
  call('/auth/password', { method: 'POST', body: JSON.stringify({ current, next }) });

export const fetchSubmission = () =>
  call('/student/submission') as Promise<{ round: number; closed: boolean; submission: Submission | null }>;

export const saveSubmission = (payload: unknown) =>
  call('/student/submission', { method: 'PUT', body: JSON.stringify(payload) });

export const carryOver = () =>
  call('/student/submission/carry-over', { method: 'POST' }) as Promise<{ from: number; carriedArtworks: number }>;

export const submit = () =>
  call('/student/submission/submit', { method: 'POST' }) as Promise<{ warnings: string[] }>;

export type RoundResult = {
  round: number;
  roundScore: number;
  delta?: number;
  prevRound?: number;
  weakest: number | null;
  works: { seq: number; title: string | null; isPresent: boolean; score: number | null }[];
};

export const fetchResults = () =>
  call('/student/results') as Promise<{ rounds: RoundResult[] }>;

export const unsubmit = () => call('/student/submission/unsubmit', { method: 'POST' });

export async function uploadImage(seq: number, file: File) {
  const fd = new FormData();
  fd.append('image', file);
  return call(`/student/submission/artwork/${seq}/image`, { method: 'POST', body: fd }) as
    Promise<{ imagePath: string; imageUrl: string | null; bytes: number }>;
}

/**
 * 이전 회차에서 가져온 값의 스냅샷.
 *
 * 서버는 어느 칸이 복사된 것인지 기록하지 않는다. 기록할 이유도 없다.
 * 표시가 필요한 쪽은 화면이므로 화면이 가지고 있는다.
 * 지금 값이 스냅샷과 같으면 아직 손대지 않은 것이고, 다르면 학생이 고친 것이다.
 */
const SNAP = (round: number) => `carried:${round}`;

export const saveSnapshot = (round: number, snap: Record<string, string>) =>
  localStorage.setItem(SNAP(round), JSON.stringify(snap));

export function loadSnapshot(round: number): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(SNAP(round)) ?? '{}'); } catch { return {}; }
}
