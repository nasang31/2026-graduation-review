-- ============================================================
-- 추가 마이그레이션 · 점수 회차 일치 검사
-- ============================================================
-- 이미 01_schema.sql을 실행해 둔 프로젝트에서만 쓴다.
-- 기존 데이터를 건드리지 않는다. 검사 규칙 하나를 더할 뿐이다.
--
-- 점수의 회차가 작품의 회차와 다르면 저장을 막는다.
-- 어긋나면 두 회차의 집계가 동시에 틀어지는데, 화면 어디에도 드러나지 않아
-- 성적이 나온 뒤에야 발견된다.

BEGIN;

-- ------------------------------------------------------------
-- 점수 회차 일치 검사
-- ------------------------------------------------------------
-- 점수의 회차는 그 작품이 속한 회차와 반드시 같아야 한다.
-- 응용 계층에서 이미 막지만 여기서 한 번 더 잡는다.
-- 이 값이 어긋나면 두 회차의 집계가 동시에 틀어지고,
-- 화면 어디에도 드러나지 않아 성적이 나온 뒤에야 발견된다.
CREATE OR REPLACE FUNCTION trg_score_round_match() RETURNS TRIGGER AS $$
DECLARE aw_round SMALLINT;
BEGIN
    SELECT s.round INTO aw_round
    FROM artwork a JOIN submission s ON s.id = a.submission_id
    WHERE a.id = NEW.artwork_id;

    IF aw_round IS DISTINCT FROM NEW.round THEN
        RAISE EXCEPTION '점수의 회차(%)가 작품의 회차(%)와 다릅니다.', NEW.round, aw_round;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = public, pg_temp;

CREATE TRIGGER score_round_match BEFORE INSERT OR UPDATE ON score
    FOR EACH ROW EXECUTE FUNCTION trg_score_round_match();

COMMIT;

-- 기존 데이터에 어긋난 것이 있는지 확인 (0건이어야 정상)
SELECT count(*) AS "회차가 어긋난 점수"
FROM score sc
JOIN artwork a ON a.id = sc.artwork_id
JOIN submission s ON s.id = a.submission_id
WHERE sc.round <> s.round;
