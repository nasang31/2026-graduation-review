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
};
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
export const resetPassword = (studentNo: string) =>
  call(`/admin/students/${studentNo}/reset-password`, { method: 'POST' });

export type Judge = { id: number; name: string; loginId: string; rounds: number[] };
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

export const GRADES = ['A+','A0','A-','B+','B0','B-','C+','C0','C-','D+','D0','F'];
