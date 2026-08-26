-- ============================================================
-- 추가 마이그레이션 · 심사 순서
-- ============================================================
-- 이미 01_schema.sql을 실행해 둔 프로젝트에서만 쓴다.
-- 새로 만드는 경우에는 01_schema.sql에 이미 포함되어 있으므로 실행할 필요가 없다.
-- 기존 데이터를 건드리지 않는다. 열 하나를 더할 뿐이다.

BEGIN;

ALTER TABLE submission ADD COLUMN IF NOT EXISTS display_order SMALLINT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_submission_order
  ON submission (round, display_order) WHERE display_order IS NOT NULL;

COMMIT;

-- 확인
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'submission' AND column_name = 'display_order';
