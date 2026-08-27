/**
 * 종이 심사서.
 *
 * PDF 라이브러리를 쓰지 않고 인쇄용 HTML을 만든다.
 * 서버에서 PDF를 만들면 한글 글꼴을 따로 심어야 하고, 빠뜨리면 글자가 통째로
 * 네모로 나온다. 그 사고는 인쇄 직전에야 발견된다.
 * 브라우저는 이미 한글을 알고 있으므로 그 힘을 빌린다.
 * 관리자가 열어서 인쇄하거나 PDF로 저장하면 된다.
 *
 * 이 종이는 태블릿이 죽었을 때만 쓴다. 그래서 화면과 순서·항목이 같아야 한다.
 * 심사위원이 종이와 화면을 오가며 다른 것을 보게 하면 안 된다.
 */

type Artwork = {
  seq: number;
  isPresent: boolean;
  title: string | null;
  field: string | null;
  overview: string | null;
  imageUrl: string | null;
};

type Student = {
  order: number | null;
  studentNo: string;
  name: string;
  sourceTitle: string | null;
  sourceAuthor: string | null;
  artworks: Artwork[];
};

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** 개요는 두어 줄만 싣는다. 종이는 자리가 정해져 있고 실물이 눈앞에 있다. */
const clip = (v: string | null, n = 90) => {
  const s = (v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};

export function buildSheets(round: number, students: Student[], grades: string[]): string {
  const page = (s: Student) => `
  <section class="sheet">
    <header>
      <div class="ttl">
        <b>${round}차 졸업작품 심사</b>
        <span>공간연출과</span>
      </div>
      <div class="judge">심사위원 <span class="blank"></span></div>
    </header>

    <div class="who">
      <div class="no">${s.order ?? '—'}</div>
      <div class="nm">
        <b>${esc(s.name)}</b><span>${esc(s.studentNo)}</span>
      </div>
      <div class="src">
        <div><i>원작</i> ${esc(s.sourceTitle) || '<span class="none">미기재</span>'}</div>
        <div><i>작가</i> ${esc(s.sourceAuthor) || '<span class="none">미기재</span>'}</div>
      </div>
    </div>

    ${[1, 2, 3].map((seq) => {
      const a = s.artworks.find((x) => x.seq === seq);
      const present = !!a?.isPresent;
      return `
      <div class="work${present ? '' : ' absent'}">
        <div class="wk-no">${seq}</div>
        <div class="wk-img">
          ${present && a?.imageUrl
            ? `<img src="${esc(a.imageUrl)}" alt="">`
            : `<div class="noimg">${present ? '사진 없음' : '미제출'}</div>`}
        </div>
        <div class="wk-body">
          <div class="wk-head">
            <b>${present ? esc(a?.title) : '미제출'}</b>
            ${present && a?.field ? `<em>${esc(a.field)}</em>` : ''}
          </div>
          <p>${present ? esc(clip(a?.overview ?? null)) : '제출되지 않았습니다. 0점으로 집계됩니다.'}</p>
          <div class="grades">
            ${grades.map((g) => `<span class="g${g === 'F' ? ' f' : ''}">${g}</span>`).join('')}
          </div>
        </div>
      </div>`;
    }).join('')}

    <footer>
      <label class="nom"><span class="box"></span> 우수작 후보</label>
      <div class="memo">비고 <span class="line"></span></div>
    </footer>
  </section>`;

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<title>${round}차 종이 심사서</title>
<style>
  @page { size: A4 portrait; margin: 12mm 10mm; }

  * { box-sizing: border-box; }
  body {
    margin: 0; color: #111;
    font-family: 'Pretendard', -apple-system, 'Apple SD Gothic Neo',
                 'Malgun Gothic', 'Noto Sans KR', sans-serif;
    font-size: 10pt; line-height: 1.45;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }

  /* 한 학생이 한 장. 마지막 장 뒤에 빈 장이 나오지 않게 한다. */
  .sheet { page-break-after: always; height: 273mm; display: flex; flex-direction: column; }
  .sheet:last-child { page-break-after: auto; }

  header { display: flex; align-items: flex-end; border-bottom: 1.5pt solid #111; padding-bottom: 3mm; }
  .ttl b { font-size: 13pt; }
  .ttl span { color: #666; margin-left: 4mm; font-size: 9pt; }
  .judge { margin-left: auto; font-size: 9pt; color: #444; }
  .judge .blank { display: inline-block; width: 32mm; border-bottom: 0.5pt solid #999; }

  .who { display: flex; align-items: center; gap: 5mm; padding: 4mm 0; border-bottom: 0.5pt solid #ccc; }
  .who .no {
    width: 11mm; height: 11mm; border: 1.2pt solid #111; border-radius: 50%;
    display: grid; place-items: center; font-size: 12pt; font-weight: 700;
  }
  .who .nm b { font-size: 14pt; }
  .who .nm span { color: #666; margin-left: 2.5mm; font-size: 9pt; }
  .who .src { margin-left: auto; text-align: right; font-size: 9pt; color: #333; }
  .who .src i { color: #888; font-style: normal; margin-right: 2mm; }
  .none { color: #aaa; }

  .work { display: flex; gap: 4mm; padding: 4mm 0; border-bottom: 0.5pt solid #ddd; flex: 1; }
  .work.absent { color: #999; }
  .wk-no {
    width: 6mm; font-size: 11pt; font-weight: 700; color: #111;
    border-top: 1.5pt solid #111; padding-top: 1mm;
  }
  .work.absent .wk-no { color: #bbb; border-top-color: #ccc; }

  .wk-img { width: 38mm; flex: none; }
  .wk-img img {
    width: 38mm; height: 28mm; object-fit: cover;
    border: 0.5pt solid #ccc; display: block;
  }
  .noimg {
    width: 38mm; height: 28mm; border: 0.5pt dashed #ccc;
    display: grid; place-items: center; color: #aaa; font-size: 8pt;
  }

  .wk-body { flex: 1; min-width: 0; }
  .wk-head b { font-size: 11pt; }
  .wk-head em {
    font-style: normal; font-size: 8pt; color: #555;
    border: 0.5pt solid #bbb; border-radius: 2pt; padding: 0.3mm 1.5mm; margin-left: 2mm;
  }
  .wk-body p {
    margin: 1.5mm 0 3mm; font-size: 9pt; color: #444;
    word-break: keep-all; overflow-wrap: anywhere;
  }

  /* 등급은 동그라미 친다. 12칸이 한 줄에 들어가야 손이 헤매지 않는다. */
  .grades { display: flex; gap: 1.2mm; }
  .grades .g {
    width: 9.5mm; height: 9.5mm; border: 0.6pt solid #666; border-radius: 50%;
    display: grid; place-items: center; font-size: 8.5pt; font-weight: 600;
  }
  .grades .g.f { border-color: #b3392e; color: #b3392e; }
  .work.absent .grades { opacity: .25; }

  footer { display: flex; align-items: center; gap: 6mm; padding-top: 4mm; }
  .nom { display: flex; align-items: center; gap: 2mm; font-size: 10pt; font-weight: 600; }
  .nom .box { width: 5mm; height: 5mm; border: 1pt solid #111; display: inline-block; }
  .memo { flex: 1; display: flex; align-items: center; gap: 2mm; font-size: 9pt; color: #888; }
  .memo .line { flex: 1; border-bottom: 0.5pt solid #ccc; height: 5mm; }

  /* 화면에서 볼 때만 보이는 안내 */
  .hint { padding: 6mm 10mm; background: #fdf7e6; border-bottom: 1pt solid #e0d3a0; font-size: 10pt; }
  @media print { .hint { display: none; } }
</style></head>
<body>
<div class="hint">
  <b>인쇄하려면 Ctrl+P (Mac은 ⌘+P)를 누르세요.</b>
  용지 A4, 여백 기본값, 배경 그래픽 켜기로 인쇄하시면 됩니다.
  PDF로 저장하려면 인쇄 창의 대상에서 <b>PDF로 저장</b>을 고르세요.
  학생 ${students.length}명 · ${students.length}장입니다.
</div>
${students.map(page).join('')}
</body></html>`;
}
