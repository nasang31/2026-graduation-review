-- ============================================================
-- 추가 마이그레이션 · 우수작 후보
-- ============================================================
-- 이미 01_schema.sql을 실행해 둔 프로젝트에서만 쓴다.
-- 기존 데이터를 건드리지 않는다. 표 하나를 더할 뿐이다.

BEGIN;

CREATE TABLE IF NOT EXISTS nomination (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    round       SMALLINT NOT NULL REFERENCES round_state(round),
    judge_id    BIGINT   NOT NULL REFERENCES judge(id)   ON DELETE CASCADE,
    student_id  BIGINT   NOT NULL REFERENCES student(id) ON DELETE CASCADE,
    nominated   BOOLEAN  NOT NULL DEFAULT TRUE,
    saved_at    TIMESTAMPTZ NOT NULL,
    synced_at   TIMESTAMPTZ,
    UNIQUE (round, judge_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_nomination_round ON nomination (round) WHERE nominated;

-- 외부 접근 차단 (다른 표와 동일하게)
ALTER TABLE nomination ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON nomination FROM anon, authenticated;

COMMIT;

-- 확인
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'nomination';
