/**
 * 기기 저장소.
 *
 * localStorage를 쓰지 않는다. 용량이 5MB 안팎이고 동기 API라
 * 이미지 90장을 담을 수 없다. IndexedDB로 간다.
 *
 * 가장 중요한 규칙 — 점수는 서버 수신이 확인되기 전까지 어떤 경로로도 지우지 않는다.
 * 회차 자료를 갈아끼울 때도, 로그아웃할 때도, 세션이 끊길 때도 남긴다 (v5 §4-6).
 */

const DB_NAME = 'kaywon-review';
const DB_VERSION = 2;

export const STORE_META = 'meta';       // 토큰·설정·상태
export const STORE_BUNDLE = 'bundle';   // 회차 자료
export const STORE_SCORES = 'scores';   // 채점 결과. 지우지 않는 곳
export const STORE_IMAGES = 'images';   // 이미지 blob
export const STORE_NOMS = 'nominations'; // 우수작 후보. 점수와 같은 규칙으로 다룬다

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of [STORE_META, STORE_BUNDLE, STORE_SCORES, STORE_IMAGES, STORE_NOMS]) {
        if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

export const get = <T>(store: string, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key));
export const put = (store: string, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key));
export const del = (store: string, key: string) => run(store, 'readwrite', (s) => s.delete(key));
export const keys = (store: string) => run<IDBValidKey[]>(store, 'readonly', (s) => s.getAllKeys());
export const all = <T>(store: string) => run<T[]>(store, 'readonly', (s) => s.getAll());

// ---------------------------------------------------------------
// 도메인 타입
// ---------------------------------------------------------------

export type Artwork = {
  artworkId: number;
  seq: number;
  isPresent: boolean;
  title: string | null;
  field: string | null;
  overview: string | null;
  keywords: string[];
  content: string | null;
  sizeW: number | null;
  sizeH: number | null;
  sizeD: number | null;
  material: string | null;
  imagePath: string | null;
};

export type Student = {
  studentId: number;
  studentNo: string;
  name: string;
  submissionId: number;
  isSubmitted: boolean;
  sourceTitle: string | null;
  sourceAuthor: string | null;
  sourceSynopsis: string | null;
  artworks: Artwork[];
};

export type Bundle = {
  round: number;
  fetchedAt: string;
  judgingStartedAt: string | null;
  totalSlots: number;
  students: Student[];
  myScores: { artworkId: number; grade: string; isFinal: boolean; savedAt: string }[];
  myNominations: number[];
  previousGrades: { round: number; studentId: number; seq: number; grade: string }[];
};

/** 기기에 쌓이는 점수 한 건. uploaded가 true가 되기 전까지 절대 삭제 대상이 아니다. */
export type LocalScore = {
  judgeId: number;
  artworkId: number;
  round: number;
  grade: string;
  isFinal: boolean;
  savedAt: string;   // 확정을 누른 시각. 전송 시각이 아니다
  uploaded: boolean;
};

// ---------------------------------------------------------------

export const bundleKey = (round: number) => `round:${round}`;
/**
 * 점수 저장 키.
 *
 * 심사위원 id가 반드시 들어간다.
 * 이것이 없으면 태블릿 한 대를 두 심사위원이 번갈아 쓸 때
 * 앞사람이 매긴 점수가 뒷사람 화면에 자기 것처럼 보인다.
 * 회차 중간에 기기를 빌려주는 상황은 현장에서 충분히 일어난다.
 */
export const scoreKey = (judgeId: number, round: number, artworkId: number) =>
  `${judgeId}:${round}:${artworkId}`;

export async function saveBundle(b: Bundle) {
  await put(STORE_BUNDLE, bundleKey(b.round), b);
}

export async function loadBundle(round: number) {
  return get<Bundle>(STORE_BUNDLE, bundleKey(round));
}

/**
 * 새 회차 자료를 받을 때 이전 회차 자료를 지운다.
 * 자료와 이미지만 지운다. 점수는 건드리지 않는다.
 */
export async function dropOtherRounds(keep: number) {
  for (const k of await keys(STORE_BUNDLE)) {
    if (k !== bundleKey(keep)) await del(STORE_BUNDLE, String(k));
  }
  for (const k of await keys(STORE_IMAGES)) {
    if (!String(k).startsWith(`r${keep}/`)) await del(STORE_IMAGES, String(k));
  }
}

export async function saveScore(s: LocalScore) {
  await put(STORE_SCORES, scoreKey(s.judgeId, s.round, s.artworkId), s);
}

export async function loadScores(judgeId: number, round: number): Promise<LocalScore[]> {
  const rows = await all<LocalScore>(STORE_SCORES);
  return rows.filter((r) => r.judgeId === judgeId && r.round === round);
}

/** 전송이 남은 점수. 로그아웃한 심사위원 것도 남아 있으므로 전체를 본다. */
export async function pendingScores(judgeId?: number): Promise<LocalScore[]> {
  const rows = await all<LocalScore>(STORE_SCORES);
  return rows.filter((r) => !r.uploaded && r.isFinal && (judgeId == null || r.judgeId === judgeId));
}

export async function markUploaded(judgeId: number, round: number, artworkIds: number[]) {
  for (const id of artworkIds) {
    const k = scoreKey(judgeId, round, id);
    const s = await get<LocalScore>(STORE_SCORES, k);
    if (s) await put(STORE_SCORES, k, { ...s, uploaded: true });
  }
}

// ---------------------------------------------------------------
// 우수작 후보
// ---------------------------------------------------------------

/**
 * 후보 한 건.
 *
 * 껐을 때도 행을 남긴다. 지우면 '취소했다'와 '아직 안 보냈다'를 구별할 수 없어
 * 오프라인에서 켰다 껐다 한 순서를 서버에서 맞출 수 없게 된다.
 */
export type LocalNomination = {
  judgeId: number;
  studentId: number;
  round: number;
  nominated: boolean;
  savedAt: string;
  uploaded: boolean;
};

export const nomKey = (judgeId: number, round: number, studentId: number) =>
  `${judgeId}:${round}:${studentId}`;

export async function saveNomination(n: LocalNomination) {
  await put(STORE_NOMS, nomKey(n.judgeId, n.round, n.studentId), n);
}

export async function loadNominations(judgeId: number, round: number): Promise<LocalNomination[]> {
  const rows = await all<LocalNomination>(STORE_NOMS);
  return rows.filter((r) => r.judgeId === judgeId && r.round === round);
}

export async function pendingNominations(judgeId?: number): Promise<LocalNomination[]> {
  const rows = await all<LocalNomination>(STORE_NOMS);
  return rows.filter((r) => !r.uploaded && (judgeId == null || r.judgeId === judgeId));
}

export async function markNomsUploaded(judgeId: number, round: number, studentIds: number[]) {
  for (const id of studentIds) {
    const k = nomKey(judgeId, round, id);
    const n = await get<LocalNomination>(STORE_NOMS, k);
    if (n) await put(STORE_NOMS, k, { ...n, uploaded: true });
  }
}
