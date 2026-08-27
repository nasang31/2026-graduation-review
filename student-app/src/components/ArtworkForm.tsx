import { useRef, useState } from 'react';
import { Artwork, uploadImage } from '../lib/api';

export const FIELDS = ['공간설계', '오브제', '디지로그', '3D 프레젠테이션'] as const;

type Props = {
  seq: number;
  value: Artwork;
  locked: boolean;
  required: boolean;
  carried: (key: string) => boolean;
  onChange: (patch: Partial<Artwork>) => void;
};

export default function ArtworkForm({ seq, value, locked, required, carried, onChange }: Props) {
  const file = useRef<HTMLInputElement>(null);
  /**
   * 화면에 보여줄 사진.
   *
   * 방금 고른 파일이 있으면 그것을, 없으면 서버에 저장된 것을 쓴다.
   * 서버 주소를 함께 두지 않으면 제출 후 다시 들어왔을 때
   * 무슨 사진을 올렸는지 알 수 없다. 수정하러 온 학생이 가장 먼저 볼 것이다.
   */
  const [preview, setPreview] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const k = (name: string) => `${seq}.${name}`;
  const shown = preview ?? value.imageUrl ?? null;

  async function pickImage(f: File | undefined) {
    if (!f) return;
    setUploadError(null);
    setUploading(true);
    try {
      const r = await uploadImage(seq, f);
      setPreview(URL.createObjectURL(f));
      onChange({ imagePath: r.imagePath, imageUrl: r.imageUrl });
    } catch (e: any) {
      setUploadError(e.message);
    } finally {
      setUploading(false);
    }
  }

  const num = (v: string) => (v === '' ? null : Math.max(0, Number(v.replace(/[^\d]/g, '')) || 0));

  return (
    <>
      <div className="field" data-carried={carried(k('title'))}>
        <label htmlFor={k('title')}>
          작품명{required && <span className="req">*</span>}
          <span className="carried-mark">이전 회차에서 가져옴</span>
        </label>
        <input id={k('title')} type="text" disabled={locked} value={value.title ?? ''}
               onChange={(e) => onChange({ title: e.target.value })} />
      </div>

      <div className="field" data-carried={carried(k('field'))}>
        <span className="lab">
          작업분야{required && <span className="req">*</span>}
          <span className="carried-mark">이전 회차에서 가져옴</span>
        </span>
        <div className="choices">
          {FIELDS.map((f) => (
            <button key={f} type="button" disabled={locked}
                    aria-pressed={value.field === f}
                    onClick={() => onChange({ field: value.field === f ? null : f })}>
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="field" data-carried={carried(k('overview'))}>
        <label htmlFor={k('overview')}>
          작업개요
          <span className="carried-mark">이전 회차에서 가져옴</span>
        </label>
        <textarea id={k('overview')} disabled={locked} value={value.overview ?? ''}
                  onChange={(e) => onChange({ overview: e.target.value })} />
      </div>

      <div className="field">
        <span className="lab">키워드 <span className="hint">최대 5개</span></span>
        <div className="keyword-row">
          {[0, 1, 2, 3, 4].map((i) => (
            <input key={i} type="text" disabled={locked}
                   aria-label={`키워드 ${i + 1}`}
                   value={value.keywords?.[i] ?? ''}
                   onChange={(e) => {
                     const next = [...(value.keywords ?? [])];
                     while (next.length < 5) next.push(null);
                     next[i] = e.target.value || null;
                     onChange({ keywords: next });
                   }} />
          ))}
        </div>
      </div>

      <div className="field" data-carried={carried(k('content'))}>
        <label htmlFor={k('content')}>
          작업내용 및 목적{required && <span className="req">*</span>}
          <span className="hint">심사위원이 화면에서 가장 오래 읽는 항목입니다</span>
          <span className="carried-mark">이전 회차에서 가져옴</span>
        </label>
        <textarea id={k('content')} disabled={locked} style={{ minHeight: 160 }}
                  value={value.content ?? ''}
                  onChange={(e) => onChange({ content: e.target.value })} />
      </div>

      <div className="field">
        <span className="lab">크기 <span className="hint">숫자만 입력하세요. 단위는 mm입니다</span></span>
        <div className="size-row">
          <input type="number" min={0} disabled={locked} aria-label="가로"
                 placeholder="가로" value={value.sizeW ?? ''}
                 onChange={(e) => onChange({ sizeW: num(e.target.value) })} />
          <span>×</span>
          <input type="number" min={0} disabled={locked} aria-label="세로"
                 placeholder="세로" value={value.sizeH ?? ''}
                 onChange={(e) => onChange({ sizeH: num(e.target.value) })} />
          <span>×</span>
          <input type="number" min={0} disabled={locked} aria-label="높이"
                 placeholder="높이" value={value.sizeD ?? ''}
                 onChange={(e) => onChange({ sizeD: num(e.target.value) })} />
          <span>mm</span>
        </div>
      </div>

      <div className="field">
        <label htmlFor={k('material')}>재료</label>
        <input id={k('material')} type="text" disabled={locked} value={value.material ?? ''}
               onChange={(e) => onChange({ material: e.target.value })} />
      </div>

      <div className="field">
        <span className="lab">
          대표 이미지{required && <span className="req">*</span>}
          <span className="hint">1장. 회차마다 새로 올립니다</span>
        </span>

        {value.imagePath || preview ? (
          <div className="preview">
            {shown
              ? <img src={shown} alt="올린 대표 이미지" />
              : <div className="preview-fallback">사진을 불러오는 중</div>}
            <div className="meta">
              <p style={{ margin: '0 0 10px' }}>
                올릴 때 긴 변 1000px으로 줄여 저장합니다.<br />
                심사 당일 태블릿이 이 이미지를 미리 받아둡니다.
              </p>
              {!locked && (
                <button className="ghost-btn" onClick={() => file.current?.click()}>
                  다른 사진으로 바꾸기
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="drop">
            <p>{uploading ? '올리는 중' : '아직 사진이 없습니다'}</p>
            <button className="ghost-btn" disabled={locked || uploading}
                    onClick={() => file.current?.click()}>
              사진 고르기
            </button>
          </div>
        )}

        {uploadError && <p className="err" style={{ marginTop: 10 }}>{uploadError}</p>}

        <input ref={file} type="file" accept="image/*" hidden
               onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
    </>
  );
}
