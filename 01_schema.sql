-- ============================================================
-- 차세대 졸업작품 심사 시스템 — DB 스키마
-- 계원예술대학교 공간연출과 | 기준 문서: 핸드오프 v5 §10
-- PostgreSQL 15+ (Supabase)
-- ============================================================
-- 실행 순서: 01_schema.sql → 02_seed.sql
-- 재실행 시 전체 초기화되므로 운영 중에는 절대 실행하지 말 것.

BEGIN;

DROP VIEW  IF EXISTS v_final_score        CASCADE;
DROP VIEW  IF EXISTS v_student_round      CASCADE;
DROP VIEW  IF EXISTS v_artwork_score      CASCADE;
DROP VIEW  IF EXISTS v_judge_progress     CASCADE;
DROP TABLE IF EXISTS admin_action         CASCADE;
DROP TABLE IF EXISTS judge_session        CASCADE;
DROP TABLE IF EXISTS score_history        CASCADE;
DROP TABLE IF EXISTS score                CASCADE;
DROP TABLE IF EXISTS artwork              CASCADE;
DROP TABLE IF EXISTS submission           CASCADE;
DROP TABLE IF EXISTS judge_round          CASCADE;
DROP TABLE IF EXISTS judge                CASCADE;
DROP TABLE IF EXISTS student              CASCADE;
DROP TABLE IF EXISTS round_state          CASCADE;
DROP TABLE IF EXISTS system_state         CASCADE;
DROP TABLE IF EXISTS grade_scale          CASCADE;

-- ============================================================
-- 0. 기준 코드
-- ============================================================

-- 등급 12단계 (v5 §6-2). D-는 삭제 확정.
-- 점수를 코드가 아니라 표에 두는 이유: 등급-점수 매핑이 바뀌어도
-- 애플리케이션 수정 없이 이 표만 고치면 된다.
CREATE TABLE grade_scale (
    grade       TEXT    PRIMARY KEY,
    points      INTEGER NOT NULL,
    sort_order  INTEGER NOT NULL UNIQUE,
    is_fail     BOOLEAN NOT NULL DEFAULT FALSE   -- F만 TRUE. 화면에서 색 구분
);

INSERT INTO grade_scale (grade, points, sort_order, is_fail) VALUES
    ('A+', 99,  1, FALSE),
    ('A0', 95,  2, FALSE),
    ('A-', 91,  3, FALSE),
    ('B+', 89,  4, FALSE),
    ('B0', 85,  5, FALSE),
    ('B-', 81,  6, FALSE),
    ('C+', 79,  7, FALSE),
    ('C0', 75,  8, FALSE),
    ('C-', 71,  9, FALSE),
    ('D+', 69, 10, FALSE),
    ('D0', 65, 11, FALSE),
    ('F',   0, 12, TRUE);

-- ============================================================
-- 1. 시스템 상태 / 회차 상태 (v5 §8-1, §8-2)
-- ============================================================

-- 단일 행. 현재 열려 있는 차수 하나만 보관한다.
CREATE TABLE system_state (
    id             BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    current_round  SMALLINT NOT NULL DEFAULT 1 CHECK (current_round BETWEEN 1 AND 3),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 회차마다 한 행. v4에서 event_setting 단일 행 구조를 분리한 것.
-- 단일 행이면 차수 전환 시 이전 회차 마감 상태가 덮어써진다.
CREATE TABLE round_state (
    round                SMALLINT PRIMARY KEY CHECK (round BETWEEN 1 AND 3),
    judge_count          SMALLINT NOT NULL,          -- 1차 4 / 2차 4 / 3차 5
    weight               NUMERIC(3,2) NOT NULL,      -- 0.20 / 0.30 / 0.50
    submission_closed_at TIMESTAMPTZ,
    judging_opened_at    TIMESTAMPTZ,                -- 관리자 '심사일 개시'
    judging_ended_at     TIMESTAMPTZ,                -- 현장 종료. 수집은 계속 열림
    sealed_at            TIMESTAMPTZ,                -- 회차 마감
    sealed_reason        TEXT,
    force_sealed         BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT chk_force_sealed_reason
        CHECK (NOT force_sealed OR sealed_reason IS NOT NULL)
);

-- ============================================================
-- 2. 사람
-- ============================================================

CREATE TABLE student (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_no  TEXT    NOT NULL UNIQUE,             -- 학번. 로그인 ID
    name        TEXT    NOT NULL,
    pw_hash     TEXT    NOT NULL,                    -- 초기값은 학번의 해시
    pw_changed  BOOLEAN NOT NULL DEFAULT FALSE,      -- FALSE면 로그인 직후 변경 화면 강제
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE judge (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        TEXT NOT NULL,
    login_id    TEXT NOT NULL UNIQUE,
    pw_hash     TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 참여 회차. 3차 합류자는 (judge, 3) 한 행만 갖는다.
CREATE TABLE judge_round (
    judge_id  BIGINT   NOT NULL REFERENCES judge(id) ON DELETE CASCADE,
    round     SMALLINT NOT NULL REFERENCES round_state(round),
    PRIMARY KEY (judge_id, round)
);

-- 심사위원 최대 6명 (v5 §8-4)
-- 행 단위 트리거로 만들면 한 문장에 여러 명을 넣을 때 뚫린다.
-- 같은 문장에서 삽입된 행이 서로에게 보이지 않기 때문이다. 문장 단위로 센다.
CREATE OR REPLACE FUNCTION trg_judge_limit() RETURNS TRIGGER AS $$
DECLARE n INTEGER;
BEGIN
    SELECT count(*) INTO n FROM judge;
    IF n > 6 THEN
        RAISE EXCEPTION '심사위원은 최대 6명까지 등록할 수 있습니다. (현재 %명)', n;
    END IF;
    RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER judge_limit AFTER INSERT ON judge
    FOR EACH STATEMENT EXECUTE FUNCTION trg_judge_limit();

-- ============================================================
-- 3. 학생 제출 (v5 §5)
-- ============================================================

CREATE TABLE submission (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id       BIGINT   NOT NULL REFERENCES student(id) ON DELETE CASCADE,
    round            SMALLINT NOT NULL REFERENCES round_state(round),

    -- 원작 정보. 이미 결정된 상태로 들어오며 채점 대상이 아니다.
    source_title     TEXT,        -- 원작 텍스트명
    source_author    TEXT,        -- 작가명
    source_synopsis  TEXT,        -- 줄거리

    -- 심사 순서 (회차별)
    --
    -- 관리자가 정하고 심사위원 전원이 같은 순서를 따른다.
    -- 회차마다 따로 정할 수 있어 submission에 둔다. 학생 속성이 아니라
    -- '그 회차에 몇 번째로 볼 것인가'이기 때문이다.
    -- 비어 있으면 학번 순으로 보인다.
    display_order    SMALLINT,

    -- 제출 상태와 잠금은 별개다 (v5 §5-4)
    is_submitted     BOOLEAN NOT NULL DEFAULT FALSE,
    submitted_at     TIMESTAMPTZ,
    unlocked_at      TIMESTAMPTZ, -- 마감 후 관리자가 이 학생만 다시 열어준 시각
    unlocked_reason  TEXT,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

    UNIQUE (student_id, round),
    CONSTRAINT chk_unlock_reason
        CHECK (unlocked_at IS NULL OR unlocked_reason IS NOT NULL)
);

CREATE INDEX idx_submission_round ON submission (round);
-- 회차 안에서 순서 번호가 겹치지 않게 한다. 같은 번호가 둘이면 순서가 무의미해진다.
CREATE UNIQUE INDEX idx_submission_order ON submission (round, display_order)
  WHERE display_order IS NOT NULL;

CREATE TABLE artwork (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    submission_id  BIGINT   NOT NULL REFERENCES submission(id) ON DELETE CASCADE,
    seq            SMALLINT NOT NULL CHECK (seq BETWEEN 1 AND 3),

    title          TEXT,
    field          TEXT CHECK (field IN ('공간설계','오브제','디지로그','3D 프레젠테이션')),
    overview       TEXT,          -- 작업개요
    keyword1       TEXT,
    keyword2       TEXT,
    keyword3       TEXT,
    keyword4       TEXT,
    keyword5       TEXT,
    content        TEXT,          -- 작업내용 및 목적. 심사 화면의 본문
    size_w         INTEGER,       -- mm
    size_h         INTEGER,
    size_d         INTEGER,
    material       TEXT,
    image_path     TEXT,          -- 대표 이미지 1장. 1000px WebP

    -- 제출 판정 (v5 §5-6): 작품명과 대표 이미지가 모두 있으면 TRUE
    is_present     BOOLEAN GENERATED ALWAYS AS (
        title IS NOT NULL AND btrim(title) <> ''
        AND image_path IS NOT NULL AND btrim(image_path) <> ''
    ) STORED,

    UNIQUE (submission_id, seq)
);

CREATE INDEX idx_artwork_submission ON artwork (submission_id);

-- ============================================================
-- 4. 점수 (v5 §6, §8-5)
-- ============================================================

CREATE TABLE score (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    artwork_id  BIGINT   NOT NULL REFERENCES artwork(id) ON DELETE CASCADE,
    judge_id    BIGINT   NOT NULL REFERENCES judge(id),
    round       SMALLINT NOT NULL REFERENCES round_state(round),  -- 조회 편의용 비정규화

    grade       TEXT     NOT NULL REFERENCES grade_scale(grade),
    points      INTEGER  NOT NULL,        -- 저장 시점의 환산값. 등급표가 바뀌어도 과거 점수 불변
    is_final    BOOLEAN  NOT NULL DEFAULT FALSE,   -- 확정 2단계 (v5 §7-7)

    -- 누가 왜 넣었는지 (v5 §8-5). 작년 42.5점 사건 재발 방지의 핵심
    entry_type  TEXT     NOT NULL DEFAULT 'judge'
                CHECK (entry_type IN ('judge','admin','paper')),
    entered_by  TEXT,                     -- 관리자 기입 시 실행자 표기
    reason      TEXT,
    saved_at    TIMESTAMPTZ NOT NULL DEFAULT now(),  -- 기기에서 확정한 시각
    synced_at   TIMESTAMPTZ,                         -- 서버 수신 시각. NULL이면 미수신

    UNIQUE (artwork_id, judge_id),
    -- 심사위원 직접 입력이 아니면 사유가 반드시 있어야 한다
    CONSTRAINT chk_entry_reason
        CHECK (entry_type = 'judge' OR reason IS NOT NULL)
);

CREATE INDEX idx_score_round_judge ON score (round, judge_id);
CREATE INDEX idx_score_artwork      ON score (artwork_id);

-- 등급을 넣으면 점수는 표에서 자동으로 따라온다. 손으로 넣지 않는다.
CREATE OR REPLACE FUNCTION trg_score_points() RETURNS TRIGGER AS $$
BEGIN
    SELECT g.points INTO NEW.points FROM grade_scale g WHERE g.grade = NEW.grade;
    IF NEW.points IS NULL THEN
        RAISE EXCEPTION '등급 %는 사용할 수 없습니다. grade_scale에 정의된 12단계만 허용됩니다.', NEW.grade;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER score_points BEFORE INSERT OR UPDATE OF grade ON score
    FOR EACH ROW EXECUTE FUNCTION trg_score_points();

-- ------------------------------------------------------------
-- 우수작 후보
-- ------------------------------------------------------------
-- 점수와 별개다.
--
-- 우수작은 점수 순으로 정해지지 않는다. 심사위원들이 협의로 결정하며
-- 3등이 뽑히기도 한다. 그래서 집계에 어떤 영향도 주지 않는다.
-- 심사위원이 현장에서 '이 학생은 논의 대상'이라고 표시해 두는 기록일 뿐이다.
--
-- 학생 단위다. 작품 하나가 아니라 그 학생을 후보로 올린다.
-- 순위는 매기지 않는다. 체크만 한다.
--
-- 취소를 삭제가 아니라 nominated = FALSE 로 남기는 이유는
-- 오프라인에서 켰다 껐다 한 것을 나중에 순서대로 맞추기 위해서다.
-- 행이 사라지면 '취소했다'와 '아직 안 보냈다'를 구별할 수 없다.
CREATE TABLE nomination (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    round       SMALLINT NOT NULL REFERENCES round_state(round),
    judge_id    BIGINT   NOT NULL REFERENCES judge(id)   ON DELETE CASCADE,
    student_id  BIGINT   NOT NULL REFERENCES student(id) ON DELETE CASCADE,
    nominated   BOOLEAN  NOT NULL DEFAULT TRUE,
    saved_at    TIMESTAMPTZ NOT NULL,      -- 기기에서 누른 시각
    synced_at   TIMESTAMPTZ,
    UNIQUE (round, judge_id, student_id)
);

CREATE INDEX idx_nomination_round ON nomination (round) WHERE nominated;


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

-- 덮어쓰지 않는다. 수정하면 이력이 한 줄 쌓인다 (v5 §8-5).
--
-- score_id에 CASCADE를 걸지 않는다. 관리자가 점수를 리셋하면 score 행이 사라지는데
-- 연쇄 삭제가 걸려 있으면 방금 남긴 이력까지 함께 없어진다. 이력을 남기는 의미가 사라진다.
-- 대신 대상 정보를 이력 자체에 적어 행이 사라져도 무엇이었는지 알 수 있게 한다.
CREATE TABLE score_history (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    score_id    BIGINT,                                              -- 리셋되면 가리키는 행이 없다
    artwork_id  BIGINT NOT NULL REFERENCES artwork(id) ON DELETE CASCADE,
    judge_id    BIGINT NOT NULL REFERENCES judge(id),
    old_grade   TEXT,
    new_grade   TEXT,                                                -- NULL이면 삭제된 것
    reason      TEXT,
    changed_by  TEXT,
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_history_artwork ON score_history (artwork_id, judge_id);

CREATE OR REPLACE FUNCTION trg_score_history() RETURNS TRIGGER AS $$
BEGIN
    IF OLD.grade IS DISTINCT FROM NEW.grade THEN
        INSERT INTO score_history (score_id, artwork_id, judge_id, old_grade, new_grade, reason, changed_by)
        VALUES (OLD.id, OLD.artwork_id, OLD.judge_id, OLD.grade, NEW.grade, NEW.reason, NEW.entered_by);
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER score_history_log AFTER UPDATE ON score
    FOR EACH ROW EXECUTE FUNCTION trg_score_history();

-- ============================================================
-- 5. 세션 / 감사 기록
-- ============================================================

CREATE TABLE judge_session (
    judge_id       BIGINT   NOT NULL REFERENCES judge(id) ON DELETE CASCADE,
    round          SMALLINT NOT NULL REFERENCES round_state(round),
    started_at     TIMESTAMPTZ,   -- 심사위원 본인이 '심사 시작'을 누른 시각 (v5 §7-1)
    last_sync_at   TIMESTAMPTZ,
    last_fetch_at  TIMESTAMPTZ,   -- 자료를 마지막으로 받아간 시각 (v5 §4-7)
    pwa_installed  BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (judge_id, round)
);

CREATE TABLE admin_action (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    action      TEXT NOT NULL,     -- 'submission_close','force_seal','unlock_student' 등
    target      TEXT,
    reason      TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- 6. 집계 뷰 (v5 §6-4)
-- ============================================================
-- 계산 순서를 지킨다.
--   ① 작품별로 심사위원 점수를 먼저 평균 — 미입력 심사위원은 모수에서 제외
--   ② 그 세 값을 다시 평균 — 학생 미제출 작품은 제외가 아니라 0점
-- 둘은 다른 규칙이다. 코드가 아니라 여기서 못 박는다.

-- ① 작품 1개의 심사위원 평균
CREATE VIEW v_artwork_score AS
SELECT a.id                AS artwork_id,
       s.id                AS submission_id,
       s.student_id,
       s.round,
       a.seq,
       a.is_present,
       count(sc.id) FILTER (WHERE sc.is_final)      AS judged_count,
       avg(sc.points) FILTER (WHERE sc.is_final)    AS avg_points
FROM artwork a
JOIN submission s ON s.id = a.submission_id
LEFT JOIN score sc ON sc.artwork_id = a.id
GROUP BY a.id, s.id, s.student_id, s.round, a.seq, a.is_present;

-- ② 학생 회차 점수. 작품 수와 무관하게 항상 3으로 나눈다.
--    슬롯 3개를 강제로 만들어 미제출분이 0으로 들어가게 한다.
CREATE VIEW v_student_round AS
SELECT st.id AS student_id,
       r.round,
       round(
           COALESCE(SUM(
               CASE WHEN v.is_present THEN COALESCE(v.avg_points, 0) ELSE 0 END
           ), 0) / 3.0
       , 2) AS round_score,
       count(v.artwork_id) FILTER (WHERE v.is_present)     AS present_count,
       count(v.artwork_id) FILTER (WHERE v.judged_count>0) AS judged_artworks
FROM student st
CROSS JOIN round_state r
LEFT JOIN v_artwork_score v
       ON v.student_id = st.id AND v.round = r.round
GROUP BY st.id, r.round;

-- ③ 최종 = 1차 0.2 + 2차 0.3 + 3차 0.5
CREATE VIEW v_final_score AS
SELECT st.id AS student_id,
       st.student_no,
       st.name,
       MAX(CASE WHEN v.round = 1 THEN v.round_score END) AS r1,
       MAX(CASE WHEN v.round = 2 THEN v.round_score END) AS r2,
       MAX(CASE WHEN v.round = 3 THEN v.round_score END) AS r3,
       round(SUM(v.round_score * rs.weight), 2)          AS final_score
FROM student st
JOIN v_student_round v ON v.student_id = st.id
JOIN round_state rs    ON rs.round = v.round
GROUP BY st.id, st.student_no, st.name;

-- ④ 심사위원 진행률. 분모는 90 고정 (v5 §1-1, §6-7).
--    미제출 작품 슬롯은 자동 충족으로 계산한다. 안 그러면 분모가 사람마다 달라진다.
--
--    주의 — '자동 충족'은 심사위원 한 명 기준으로 세야 한다.
--    미제출 작품 수를 전체 기준으로 더하면 아무도 채점하지 않아도
--    진행률이 100%로 보이고, 회차 마감의 미수신 검사가 통째로 무력화된다.
CREATE VIEW v_judge_progress AS
SELECT j.id   AS judge_id,
       j.name,
       jr.round,
       (SELECT count(*)::int FROM student) * 3 AS total_slots,
       (SELECT count(*)::int
          FROM v_artwork_score v
          LEFT JOIN score sc
                 ON sc.artwork_id = v.artwork_id
                AND sc.judge_id   = j.id
                AND sc.is_final
         WHERE v.round = jr.round
           AND (NOT v.is_present OR sc.id IS NOT NULL)
       ) AS filled,
       (SELECT count(*)::int
          FROM score sc2
         WHERE sc2.judge_id = j.id
           AND sc2.round    = jr.round
           AND sc2.is_final
           AND sc2.synced_at IS NOT NULL
       ) AS synced
FROM judge j
JOIN judge_round jr ON jr.judge_id = j.id;

COMMIT;

-- ============================================================
-- 7. 외부 접근 차단
-- ============================================================
-- Supabase는 프로젝트 URL과 anon 키만 있으면 REST API로 표에 접근하게 열어둔다.
-- anon 키는 프런트엔드 코드에 들어가므로 사실상 공개된 값이다.
-- RLS를 켜지 않으면 학번·이름·비밀번호 해시·점수가 전부 밖에서 읽히고 지워진다.
--
-- 이 시스템은 REST API를 쓰지 않는다. 백엔드가 postgres 사용자로 직접 연결하며
-- 표의 소유자라 RLS를 우회한다. 그래서 정책을 하나도 만들지 않는다.
-- RLS가 켜져 있고 정책이 없으면 API로는 아무것도 할 수 없다.
-- 필요한 상태가 정확히 그것이다.

BEGIN;

DO $$
DECLARE t RECORD;
BEGIN
    FOR t IN
        SELECT c.relname FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
    END LOOP;
END $$;

-- 권한 자체를 거두면 표가 API 목록에도 나타나지 않는다.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;

COMMIT;
