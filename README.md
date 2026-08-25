# 차세대 졸업작품 심사 시스템 — 백엔드

계원예술대학교 공간연출과 | 기준 문서: `차세대_심사시스템_핸드오프_260825_v5.md`

## 설치

```bash
npm install
cp .env.example .env      # 값을 채운다
```

`ADMIN_PW_HASH`는 평문이 아니라 해시를 넣는다.

```bash
node -e "console.log(require('bcryptjs').hashSync('실제비밀번호',10))"
```

## DB 준비

```bash
psql "$DATABASE_URL" -f ../01_schema.sql
psql "$DATABASE_URL" -f ../02_seed.sql
```

시드의 `pw_hash`는 자리표시자다. 학생 계정 비밀번호는 관리자 화면의
명단 등록에서 bcrypt(학번)로 생성된다.

## 실행

```bash
npm run dev     # 개발
npm run build && npm start   # 배포 (Render)
```

## 엔드포인트

### 인증
| | |
|---|---|
| `POST /api/auth/login/student` | 학번 + 비밀번호. `mustChangePassword`가 true면 변경 화면 강제 |
| `POST /api/auth/login/judge` | 발급 시점 차수를 토큰에 넣는다. 유효기간 30일 |
| `POST /api/auth/login/admin` | 단일 계정 |
| `POST /api/auth/password` | 학생 비밀번호 변경. 학번과 같은 값은 거부 |

### 학생
| | |
|---|---|
| `GET /api/student/submission` | 현재 회차 제출물 |
| `PUT /api/student/submission` | 임시 저장. 횟수 제한 없음 |
| `POST /api/student/submission/artwork/:seq/image` | 업로드 즉시 1000px WebP 변환 |
| `POST /api/student/submission/carry-over` | 이전 회차 텍스트 복사. 이미지는 복사하지 않음 |
| `POST /api/student/submission/submit` | 필수 6항목 검사. 작업분야 중복은 경고만 |
| `POST /api/student/submission/unsubmit` | 마감 전까지 가능 |

### 심사위원
| | |
|---|---|
| `GET /api/judge/bundle` | 회차 자료 일괄. 호출 자체가 수신 기록이 된다 |
| `POST /api/judge/start` | 심사 시작. 오프라인에서 누른 시각을 나중에 보낸다 |
| `POST /api/judge/sync` | 점수 동기화 |
| `GET /api/judge/progress` | 본인 진행률 |

### 관리자
| | |
|---|---|
| `GET /api/admin/state` | 회차별 진행 단계 |
| `POST /api/admin/round/:n/close-submission` | 제출 마감. 미제출자 명단 반환 |
| `POST /api/admin/round/:n/open-judging` | 심사일 개시 (기록용) |
| `POST /api/admin/round/:n/end-judging` | 심사 종료. **수집은 계속 열린다** |
| `POST /api/admin/round/:n/seal` | 회차 마감. `force` + `reason`으로 강제 마감 |
| `POST /api/admin/round/switch` | 차수 전환. 마감 전에는 차단 |
| `GET /api/admin/progress` | 수신 현황. 분모 90 고정 |
| `GET /api/admin/scores` | 학생 × 작품 × 심사위원 매트릭스 |
| `POST /api/admin/score` | 관리자 기입. 사유 필수 |
| `GET /api/admin/score-history` | 수정 이력 |
| `GET /api/admin/results` | 가중 합산 |

## 오프라인 동기화 계약

프론트엔드가 반드시 지켜야 하는 세 가지다.

**1. 점수는 서버 수신이 확인되기 전까지 기기에서 지우지 않는다.**
`accepted` 배열에 담겨 돌아온 `artworkId`만 업로드 완료로 표시한다.
나머지는 그대로 두고 다음 연결 때 다시 보낸다.

**2. `keepLocalData: true`가 붙은 오류는 데이터를 버리라는 뜻이 아니다.**
`ROUND_CHANGED`는 재로그인 후 다시 보내면 되고,
`ROUND_SEALED`는 관리자 확인이 필요한 상황이다. 어느 쪽도 삭제하지 않는다.

**3. `savedAt`은 기기가 확정을 누른 시각이다.**
서버는 이 값으로 충돌을 판정한다. 전송 시각을 넣으면 안 된다.
오래된 값이 최신 값을 덮어쓰지 않도록 서버가 걸러낸다.

## 검증된 동작

로컬 PostgreSQL 16에 실제로 올려 확인한 것들이다.

| 항목 | 결과 |
|---|---|
| 작품 3개 / 2개 / 1개 제출 시 회차 점수 | 99 / 66 / 33 |
| 심사위원 4명 중 2명만 입력 (B0·C0) | 80.00 — 미입력은 모수에서 제외 |
| 가중 합산 (99 / 85 / 95) | 92.80 |
| 같은 묶음 재전송 | 멱등 |
| 오래된 `savedAt`으로 덮어쓰기 시도 | 무시됨 |
| 심사 종료 후 점수 전송 | 수신됨 |
| 회차 마감 후 점수 전송 | 거부 + `keepLocalData` |
| 미수신 남은 채 마감 / 차수 전환 | 차단 |
| 사유 없는 강제 마감 / 관리자 기입 | 차단 |
| 관리자 기입 수정 | 이력 누적 |
| 등급 `D-` 입력 | 차단 |
| 심사위원 7명째 등록 | 차단 |

## 남은 것

- 이미지 업로드는 Supabase Storage 연결이 필요해 로컬에서 미검증
- 결과 확정 잠금(`is_final` 전역 잠금)과 내보내기 3종 미구현
- 종이 심사지 PDF 생성 미구현
