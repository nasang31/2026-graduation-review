/**
 * Supabase Storage.
 *
 * @supabase/supabase-js를 쓰지 않는다.
 * 그 패키지는 인증·실시간 구독까지 함께 들어 있고, 실시간 모듈이
 * Node 22 미만에서 WebSocket을 요구해 서버가 아예 뜨지 않는다.
 * 우리가 필요한 것은 파일 하나 올리는 일뿐이라 REST를 직접 부른다.
 *
 * 의존성이 하나 줄고, Node 버전에 발이 묶이지 않는다.
 */

const url = () => (process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
const key = () => process.env.SUPABASE_SERVICE_KEY ?? '';
const bucket = () => process.env.SUPABASE_BUCKET ?? 'artwork';

/** 설정이 빠졌으면 업로드 시점이 아니라 시작할 때 알아채는 편이 낫다. */
export function storageConfigured(): boolean {
  return !!(url() && key());
}

export async function upload(path: string, body: Buffer, contentType: string): Promise<void> {
  if (!storageConfigured()) {
    throw new Error('이미지 저장소가 설정되지 않았습니다. SUPABASE_URL과 SUPABASE_SERVICE_KEY를 확인해 주세요.');
  }

  const res = await fetch(`${url()}/storage/v1/object/${bucket()}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key()}`,
      apikey: key(),
      'Content-Type': contentType,
      // 같은 학생이 사진을 다시 올리면 덮어쓴다. 회차·학번·순번으로 경로가 정해지므로
      // 새 파일이 쌓이지 않고 항상 최신 한 장만 남는다.
      'x-upsert': 'true',
    },
    body: new Uint8Array(body),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`이미지 저장에 실패했습니다. (${res.status}) ${detail.slice(0, 200)}`);
  }
}

/**
 * 공개 URL.
 *
 * 심사위원 앱이 사전에 이미지를 받아 기기에 저장할 때 쓴다.
 * 프런트엔드에 별도 환경변수를 두지 않고 서버가 완성된 주소를 내려준다.
 * 빌드 시점 설정과 실행 시점 설정이 어긋날 여지를 없앤다.
 */
export function publicUrl(path: string | null): string | null {
  if (!path) return null;
  if (/^https?:\/\//.test(path)) return path;
  return `${url()}/storage/v1/object/public/${bucket()}/${path}`;
}
