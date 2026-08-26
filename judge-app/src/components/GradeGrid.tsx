export const GRADES = [
  'A+', 'A0', 'A-', 'B+', 'B0', 'B-',
  'C+', 'C0', 'C-', 'D+', 'D0', 'F',
] as const;

export type Grade = (typeof GRADES)[number];

/**
 * 세로에서는 6열 2행, 가로에서는 3열 4행으로 배치된다.
 * 배치 전환은 CSS가 맡는다. 여기서 화면을 나누면 회전할 때 선택이 풀린다.
 *
 * 가로의 3열 4행은 한 줄이 한 등급대(A / B / C / D·F)가 되어
 * 세로보다 눈으로 짚기 쉽다. 배열 순서가 그 구조를 만든다.
 */
export default function GradeGrid({
  selected, locked, held, onSelect,
}: {
  selected: Grade | null;
  locked: boolean;
  held: boolean;
  onSelect: (g: Grade) => void;
}) {
  return (
    <div className="deck" data-held={held} data-locked={locked}>
      <div className="grid" role="group" aria-label="등급 선택">
        {GRADES.map((g) => (
          <button
            key={g}
            type="button"
            className="grade"
            data-fail={g === 'F'}
            aria-pressed={selected === g}
            onClick={() => onSelect(g)}
          >
            {g}
          </button>
        ))}
      </div>
    </div>
  );
}
