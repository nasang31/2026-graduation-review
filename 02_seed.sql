-- ============================================================
-- 차세대 졸업작품 심사 시스템 — 초기 데이터
-- 기준 문서: 핸드오프 v5 §1-1, §2, §3
-- ============================================================
-- 01_schema.sql 실행 후에 돌린다.
--
-- 비밀번호 주의 —
-- 아래 pw_hash 값은 자리표시자다. 실제 값은 백엔드에서
-- bcrypt(학번)로 생성해 넣는다. SQL로 평문을 넣지 않는다.
-- 학생 계정 생성은 관리자 화면의 명단 일괄 등록이 담당하며,
-- 이 파일은 개발·테스트 환경 초기화용이다.

BEGIN;

-- ------------------------------------------------------------
-- 시스템 상태
-- ------------------------------------------------------------
INSERT INTO system_state (id, current_round) VALUES (TRUE, 1)
ON CONFLICT (id) DO UPDATE SET current_round = 1, updated_at = now();

-- ------------------------------------------------------------
-- 회차 설정 (v5 §1-1, §1-2)
--   심사위원 수: 1차 4명 / 2차 4명 / 3차 5명
--   가중치     : 0.2 / 0.3 / 0.5
-- ------------------------------------------------------------
INSERT INTO round_state (round, judge_count, weight) VALUES
    (1, 4, 0.20),
    (2, 4, 0.30),
    (3, 5, 0.50)
ON CONFLICT (round) DO NOTHING;

-- ------------------------------------------------------------
-- 학생 30명 (v5 §2)
--   입학년도 분포: 2019년 1 / 2020년 2 / 2022년 4 / 2023년 8 / 2024년 15
--   초기 비밀번호 = 학번. 최초 로그인 시 변경 강제 (pw_changed = FALSE)
-- ------------------------------------------------------------
INSERT INTO student (student_no, name, pw_hash, pw_changed) VALUES
    ('21925012', '박수성', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22025006', '김예진', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22025021', '이도윤', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22225004', '권근용', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22225022', '이도현', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22225026', '정우성', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22225031', '한민수', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325006', '김민채', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325007', '김서연', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325010', '박소영', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325014', '방미혜', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325016', '이승하', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325018', '신시현', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325020', '심수원', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22325153', '이예인', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425001', '곽민아', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425004', '김나령', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425005', '김단비', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425009', '김태희', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425012', '박연진', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425015', '변주형', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425017', '송예원', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425019', '송준서', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425022', '이은빈', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425023', '이주영', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425026', '전재이', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425028', '정지연', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425031', '차예원', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425032', '한도윤', 'REPLACE_WITH_BCRYPT', FALSE),
    ('22425034', '황유은', 'REPLACE_WITH_BCRYPT', FALSE)
ON CONFLICT (student_no) DO NOTHING;

-- ------------------------------------------------------------
-- 1차 제출 레코드 미리 생성
--   학생이 처음 로그인했을 때 빈 폼이 바로 열리도록 껍데기를 만든다.
--   2·3차는 차수 전환 시 백엔드가 생성하며 이전 회차 텍스트를 복사한다
--   (v5 §5-3. 이미지는 복사하지 않는다)
-- ------------------------------------------------------------
INSERT INTO submission (student_id, round)
SELECT id, 1 FROM student
ON CONFLICT (student_id, round) DO NOTHING;

-- 작품 슬롯 3개도 함께. 집계가 항상 3개 기준이므로 껍데기를 미리 둔다.
INSERT INTO artwork (submission_id, seq)
SELECT s.id, g.seq
FROM submission s
CROSS JOIN (VALUES (1),(2),(3)) AS g(seq)
WHERE s.round = 1
ON CONFLICT (submission_id, seq) DO NOTHING;

COMMIT;

-- ------------------------------------------------------------
-- 심사위원은 여기서 넣지 않는다.
-- 이름·ID·비밀번호를 관리자가 직접 만들어 전달하는 구조이고 (v5 §3),
-- 참여 회차 체크도 관리자 화면에서 한다 (v5 §8-4).
-- 개발 테스트용으로 필요하면 아래 형태로 넣으면 된다.
--
--   INSERT INTO judge (name, login_id, pw_hash)
--   VALUES ('테스트심사위원1', 'judge1', 'REPLACE_WITH_BCRYPT');
--   INSERT INTO judge_round (judge_id, round)
--   SELECT id, r FROM judge, generate_series(1,3) r WHERE login_id = 'judge1';
-- ------------------------------------------------------------
