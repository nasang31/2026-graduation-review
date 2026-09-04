import { useEffect, useState } from 'react';
import { fetchResults, RoundResult } from '../lib/api';

/**
 * 내 점수.
 *
 * 성적 통보가 아니라 다음 회차 준비를 위한 화면이다.
 * 그래서 작품별로 나눠 보여주고, 이전 회차가 있으면 증감을 함께 보여준다.
 * 등급으로 환산하지 않고 숫자를 그대로 쓴다.
 * 작품을 고쳐 다시 참여하는 것이 목적이라 작은 변화가 보여야 한다.
 *
 * 심사위원별 점수는 받아오지 않는다. 조회 자체에 그 정보가 없다.
 */
export default function Results() {
  const [rounds, setRounds] = useState<RoundResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchResults()
      .then((d) => setRounds(d.rounds))
      .catch((e) => setError(e.message));
  }, []);

  if (error) return <div className="banner" data-tone="lock">{error}</div>;
  if (!rounds) return <p style={{ color: 'var(--muted)' }}>불러오는 중</p>;

  if (rounds.length === 0) {
    return (
      <div className="banner">
        <b>아직 공개된 점수가 없습니다.</b>
        <br />심사가 끝나고 회차가 마감되면 여기에서 볼 수 있습니다.
      </div>
    );
  }

  return (
    <>
      <div className="banner" data-tone="brass">
        작품별 점수는 심사위원들이 준 점수의 평균입니다. 누가 몇 점을 줬는지는 공개하지 않습니다.
      </div>

      {[...rounds].reverse().map((r) => (
        <section className="result" key={r.round}>
          <div className="result-head">
            <h2>{r.round}차 심사</h2>
            <div className="total">
              <b>{r.roundScore.toFixed(2)}</b>
              {r.delta != null && (
                <span className={r.delta >= 0 ? 'up' : 'down'}>
                  {r.prevRound}차 대비 {r.delta >= 0 ? '+' : ''}{r.delta.toFixed(2)}
                </span>
              )}
            </div>
          </div>

          <div className="result-works">
            {r.works.map((w) => (
              <div className="rw" key={w.seq} data-weak={w.seq === r.weakest}>
                <div className="rw-no">작품 {w.seq}</div>
                <div className="rw-title">
                  {w.isPresent ? (w.title ?? '작품명 없음') : '제출하지 않았습니다'}
                </div>
                <div className="rw-score">
                  {w.isPresent
                    ? w.score!.toFixed(1)
                    : <span className="none">0</span>}
                </div>
              </div>
            ))}
          </div>

          {r.weakest && (
            <p className="advice">
              작품 {r.weakest}의 점수가 가장 낮습니다. 다음 회차를 준비하실 때 먼저 보완해 보세요.
            </p>
          )}

          {r.works.some((w) => !w.isPresent) && (
            <p className="advice">
              제출하지 않은 작품은 0점으로 계산됩니다. 세 작품을 모두 제출하는 것이 원칙입니다.
            </p>
          )}
        </section>
      ))}
    </>
  );
}
