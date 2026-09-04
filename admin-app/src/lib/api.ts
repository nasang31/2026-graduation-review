const API = (import.meta as any).env?.VITE_API_BASE ?? '/api';
const TOKEN = 'admin-token';

export const getToken = () => localStorage.getItem(TOKEN);
export const clearToken = () => localStorage.removeItem(TOKEN);

async function call(path: string, init: RequestInit = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? '요청에 실패했습니다.'), { status: res.status, body });
  return body;
}

export async function login(password: string) {
  const r = await call('/auth/login/admin', { method: 'POST', body: JSON.stringify({ password }) });
  localStorage.setItem(TOKEN, r.token);
  return r as { round: number };
}

export type RoundState = {
  round: number;
  judge_count: number;
  weight: number;
  submission_closed_at: string | null;
  judging_opened_at: string | null;
  judging_ended_at: string | null;
  sealed_at: string | null;
  sealed_reason: string | null;
  force_sealed: boolean;
};

export const getState = () =>
  call('/admin/state') as Promise<{ currentRound: number; rounds: RoundState[] }>;

export const closeSubmission = (round: number) =>
  call(`/admin/round/${round}/close-submission`, { method: 'POST' }) as Promise<{ notSubmitted: string[] }>;
export const reopenSubmission = (round: number) =>
  call(`/admin/round/${round}/reopen-submission`, { method: 'POST' });
export const openJudging = (round: number) =>
  call(`/admin/round/${round}/open-judging`, { method: 'POST' });
export const endJudging = (round: number) =>
  call(`/admin/round/${round}/end-judging`, { method: 'POST' });
export const seal = (round: number, body: { force?: boolean; reason?: string }) =>
  call(`/admin/round/${round}/seal`, { method: 'POST', body: JSON.stringify(body) });
export const unseal = (round: number, reason: string) =>
  call(`/admin/round/${round}/unseal`, { method: 'POST', body: JSON.stringify({ reason }) });
export const switchRound = (to: number) =>
  call('/admin/round/switch', { method: 'POST', body: JSON.stringify({ to }) });

export type Progress = {
  round: number;
  judges: { judgeId: number; name: string; totalSlots: number; filled: number; synced: number }[];
  sessions: { name: string; startedAt: string | null; lastFetchAt: string | null;
              lastSyncAt: string | null; pwaInstalled: boolean }[];
};
export const getProgress = (round: number) => call(`/admin/progress?round=${round}`) as Promise<Progress>;

export type StudentRow = {
  studentNo: string; name: string; pwChanged: boolean;
  isSubmitted: boolean; submittedAt: string | null;
  unlockedAt: string | null; presentCount: number;
  works: { seq: number; title: string | null; imagePath: string | null }[];
};

/**
 * 내보내기.
 * 서버가 파일을 내려주므로 새 탭으로 여는 대신 토큰을 실어 직접 받는다.
 */
export async function download(path: string, fallbackName: string) {
  const res = await fetch(API + path, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new Error(b.error ?? '내보내기에 실패했습니다.');
  }
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') ?? '';
  const m = /filename\*=UTF-8''([^;]+)/.exec(cd);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
export const getSubmissions = (round: number) =>
  call(`/admin/submissions?round=${round}`) as Promise<{ round: number; students: StudentRow[] }>;
export const addStudent = (studentNo: string, name: string) =>
  call('/admin/students', { method: 'POST', body: JSON.stringify({ studentNo, name }) });

export const deleteImpact = (studentNo: string) =>
  call(`/admin/students/${studentNo}/impact`) as Promise<{
    name: string; submissions: number; artworks: number; scores: number;
  }>;

export const deleteStudent = (studentNo: string, reason: string) =>
  call(`/admin/students/${studentNo}`, { method: 'DELETE', body: JSON.stringify({ reason }) });

export const unlockStudent = (studentNo: string, reason: string) =>
  call(`/admin/students/${studentNo}/unlock`, { method: 'POST', body: JSON.stringify({ reason }) });
export const passwordStatus = () =>
  call('/admin/students/password-status') as Promise<{
    broken: { studentNo: string; name: string }[]; total: number;
  }>;

export const initPasswords = (all = false) =>
  call('/admin/students/password-init', { method: 'POST', body: JSON.stringify({ all }) }) as
    Promise<{ count: number }>;

export const resetPassword = (studentNo: string) =>
  call(`/admin/students/${studentNo}/reset-password`, { method: 'POST' });

export type Judge = { id: number; name: string; loginId: string; rounds: number[] };

export const editJudge = (id: number, b: {
  name?: string; loginId?: string; password?: string; rounds?: number[];
}) => call(`/admin/judges/${id}`, { method: 'PATCH', body: JSON.stringify(b) });

export const deleteJudge = (id: number) =>
  call(`/admin/judges/${id}`, { method: 'DELETE' });

export type OrderRow = {
  studentNo: string; name: string;
  order: number | null; isSubmitted: boolean; presentCount: number;
};
export const getOrder = (round: number) =>
  call(`/admin/order?round=${round}`) as Promise<{ round: number; students: OrderRow[] }>;
export const putOrder = (round: number, orders: { studentNo: string; order: number | null }[]) =>
  call('/admin/order', { method: 'PUT', body: JSON.stringify({ round, orders }) });
export const resetOrder = (round: number) =>
  call('/admin/order/reset', { method: 'POST', body: JSON.stringify({ round }) });
export const getJudges = () => call('/admin/judges') as Promise<{ judges: Judge[] }>;
export const addJudge = (b: { name: string; loginId: string; password: string; rounds: number[] }) =>
  call('/admin/judges', { method: 'POST', body: JSON.stringify(b) });

export type ScoreCell = { grade: string; points: number; entryType: string; reason: string | null; synced: boolean };
export type ScoreMatrix = {
  round: number;
  judges: { id: number; name: string }[];
  students: {
    studentId: number; studentNo: string; name: string; isSubmitted: boolean; roundScore: number;
    artworks: { artworkId: number; seq: number; title: string | null; isPresent: boolean;
                scores: Record<number, ScoreCell> }[];
  }[];
};
export const getScores = (round: number) => call(`/admin/scores?round=${round}`) as Promise<ScoreMatrix>;

export const putScore = (b: { artworkId: number; judgeId: number; grade: string; entryType: 'admin' | 'paper'; reason: string }) =>
  call('/admin/score', { method: 'POST', body: JSON.stringify(b) });

export const getHistory = () => call('/admin/score-history') as Promise<{
  history: { id: number; oldGrade: string; newGrade: string; reason: string;
             changedBy: string; changedAt: string; studentName: string; seq: number; judgeName: string }[];
}>;

export const getResults = () => call('/admin/results') as Promise<{
  canFinalize: boolean; unsealedRounds: number[]; forceSealedRounds: number[];
  results: { studentNo: string; name: string; r1: number; r2: number; r3: number; finalScore: number }[];
}>;

export const resetScore = (artworkId: number, judgeId: number, reason: string) =>
  call(`/admin/score/${artworkId}/${judgeId}/reset`, { method: 'POST', body: JSON.stringify({ reason }) });

export const resetStatus = () => call('/admin/reset/status') as Promise<{ enabled: boolean }>;
export const resetAll = (keepSubmissions: boolean) =>
  call('/admin/reset', { method: 'POST', body: JSON.stringify({ confirm: '초기화', keepSubmissions }) });

/**
 * 종이 심사서를 새 창으로 연다.
 *
 * 주소를 그냥 열면 토큰이 실리지 않아 401이 난다.
 * 내용을 받아서 창에 직접 써 넣는다.
 */
export async function openSheets(round: number) {
  return openPrint(`/admin/print/sheets?round=${round}`);
}

/** 수업용 배포지. 학번을 주면 그 학생 한 명만 뽑는다. */
export async function openHandouts(round: number, studentNo?: string) {
  return openPrint(`/admin/print/handouts?round=${round}` +
    (studentNo ? `&studentNo=${encodeURIComponent(studentNo)}` : ''));
}

async function openPrint(path: string) {
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new Error(b.error ?? '인쇄물을 만들지 못했습니다.');
  }
  const html = await res.text();

  const w = window.open('', '_blank');
  if (!w) throw new Error('팝업이 차단되었습니다. 브라우저 주소창의 차단 표시를 눌러 허용해 주세요.');
  w.document.open();
  w.document.write(html);
  w.document.close();
}

export type Scoreboard = {
  round: number; sealed: boolean; forceSealed: boolean;
  students: {
    studentNo: string; name: string; order: number | null;
    works: { seq: number; title: string | null; isPresent: boolean; score: number | null; judged: number }[];
    roundScore: number;
  }[];
};
export const getScoreboard = (round: number) =>
  call(`/admin/scoreboard?round=${round}`) as Promise<Scoreboard>;

export const getNominations = (round: number) =>
  call(`/admin/nominations?round=${round}`) as Promise<{
    round: number;
    judges: { id: number; name: string }[];
    perJudge: { name: string; count: number }[];
    students: {
      studentId: number; studentNo: string; name: string;
      roundScore: number; finalScore: number; by: string[]; count: number;
    }[];
    none: number;
  }>;

export const GRADES = ['A+','A0','A-','B+','B0','B-','C+','C0','C-','D+','D0','F'];
