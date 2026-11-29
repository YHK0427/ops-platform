# OPS 설문 — 기술 설계

작성 2026-11-30 · 기능명세: `2026-11-30-survey-spec.md` (이 문서는 "어떻게 만드나") · 상태: **사용자 결정 반영 — 구현 계획 대기**

기존 코드 조사 결과를 기준으로 쓴다(파일 위치는 `backend/app/...`, `frontend/src/...`).

---

## 1. 큰 그림

| 부분 | 방식 | 이유 |
|---|---|---|
| 설문 구조 | `surveys.schema` **JSONB 한 덩어리** (페이지 → 질문 → 선택지, 전부 고정 문자열 ID) | 편집기가 순서 바꾸기·복사·붙여넣기를 자유롭게 하려면 한 덩어리가 단순. 질문 수십 개·응답 수십~수백 개 규모라 집계는 서버 파이썬으로 충분 |
| 응답 | `survey_responses` 1인 1행, `answers` JSONB `{질문ID: 값}` | 문구가 바뀌어도 ID로 이어짐(명세 12장 조건) |
| 공지와 연결 | `announcements.survey_id` (선택) | 공지에 붙이기. 설문은 독립 |
| 탭 | 기존 `kind` notice/resource 탭 옆에 "설문" 탭 — 화면만 추가, 공지 테이블에 kind 추가 안 함 | 설문은 별도 테이블 |
| 푸시 | 기존 `resolve_subscription_ids` + `task_send_push` | 그대로 |
| 상점 | 기존 `give_merit` 핵심 로직을 서비스 함수로 빼서 재사용 | 점수 합산·`recalculate_deposit_after` 일관성 |
| 공개 링크 | 채점 공개폼 패턴(`public_token`, `publicApi`, `check_public_rate`) 재사용 | 검증된 방어 |
| 실시간 | 없음. 목록 30초, 결과 10초 다시 불러오기 | 필요성 낮음 |
| 마감·리마인드 | 5분마다 도는 cron `task_survey_tick` | 기존 cron 패턴 |

## 2. 데이터 구조

### 2.1 `surveys`
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | int PK | |
| cohort_id | FK cohorts | |
| title, description | str/text | |
| status | `DRAFT/SCHEDULED/OPEN/PAUSED/CLOSED` | 작성 중 / 예약됨 / 받는 중 / 잠시 멈춤 / 마감 |
| opens_at | timestamptz null | 시작 예약 시각(SCHEDULED) |
| schema | JSONB | 2.2 |
| schema_version | int | 저장마다 +1. 동시 편집 충돌 감지(낙관적 잠금) |
| audience | `MEMBERS_STAFF/MEMBERS/ANYONE/SELECTED` | 기본 MEMBERS_STAFF |
| audience_member_ids, audience_user_ids | int[] | SELECTED 일 때 |
| anonymity | `NAMED/ANON/ANON_STRICT` | 6장 |
| closes_at | timestamptz null | |
| max_responses | int null | 선착순 |
| remind_hours | int null | 기본 3 |
| allow_edit, one_per_person, shuffle_questions, show_progress | bool | |
| confirm_message | text | |
| team_session_id | FK sessions null | "같은 팀원" 질문이 쓰는 세션(설문당 하나) |
| public_token | str(64) unique | 링크용, 만들 때 `secrets.token_urlsafe(32)` |
| snapshot | JSONB null | 시작 시 고정: 대상 명단, 팀 구성, 질문별 후보 명단 |
| preset_key | str null | 어떤 프리셋으로 시작했는지 |
| opened_at, closed_at, reminded_at | timestamptz null | |
| guest_uploads_blocked | bool | 계정 없는 업로드 자동 중지 상태(12장) |
| deleted_at | timestamptz null | 휴지통(30일 후 cron 영구 삭제) |
| created_by_user_id, created_at, updated_at | | |

### 2.2 `schema` JSONB 모양
```json
{
  "pages": [
    {"id": "p_x1", "title": "기본", "description": "",
     "next": {"type": "next"},
     "questions": [
       {"id": "q_a7", "type": "single", "title": "참가하나요?", "description": "",
        "image": null, "required": true, "hidden": false,
        "config": {
          "options": [{"id": "o_1", "label": "참가", "goto": "p_x2", "deleted": false},
                      {"id": "o_2", "label": "불참", "goto": "submit"}],
          "allow_other": false, "shuffle": false
        }}
     ]}
  ]
}
```
- 페이지 `next.type`: `next` | `page`(page_id) | `submit`.
- 질문 `type`: `single, multi, dropdown, people, rank, short, long, scale, stars, date, time, grid, file, info, name`.
- 종류별 `config`:
  - multi: `min, max, exact`
  - people: `source (COHORT/ATTENDEES/SAME_TEAM/STAFF/PICK)`, `session_id`, `pick_ids`, `exclude_ids`, `count_mode (EXACT/MAX/MIN)`, `count`, `exclude_self`, `reward {score, reason}`
  - rank: `options` 또는 `people_source`(people과 같은 형식), `top_n`, `reward`
  - short/long: `validate {kind, min, max, pattern}`
  - scale: `min, max, min_label, max_label`
  - grid: `rows, cols, multi_per_row, row_required`
  - file: `accept (IMAGE/PDF/ANY)`, `max_files`, `max_mb (≤50)`
- 지운 질문·선택지는 응답이 있으면 `hidden/deleted: true`로 남겨 결과 보존. 응답이 없으면 진짜 삭제.
- ID는 클라이언트가 만든다(복사·붙여넣기 시 새 ID 발급). 서버는 저장 때 중복·형식 검증.

### 2.3 `survey_responses`
| 컬럼 | 설명 |
|---|---|
| id | **uuid** PK (완전 익명에서 순번으로 순서 추정 방지) |
| survey_id | FK |
| respondent_kind | `MEMBER/USER/GUEST` |
| member_id, user_id | 실명 설문만 채움 |
| anon_key | 익명(ANON): `HMAC(서버키, "{survey_id}:{kind}:{id}")` — 본인 찾기·중복 방지용 |
| guest_token_hash | 계정 없음: 기기 토큰의 해시 |
| guest_name | 계정 없음 이름 칸 |
| team_id | 팀별 설문이면 snapshot 기준 응답자 팀 |
| answers | JSONB |
| schema_version | 제출 당시 |
| submitted_at, updated_at, edit_count | **완전 익명은 submitted_at = 날짜만, updated_at·edit_count 저장 안 함** |
| ip | 계정 없음만 |

- 중복 방지 부분 유니크 인덱스: `(survey_id, member_id)`, `(survey_id, user_id)`, `(survey_id, anon_key)`, `(survey_id, guest_token_hash)` 각각 NOT NULL 조건.

### 2.4 `survey_participations` (완전 익명 전용)
`(survey_id, respondent_kind, member_id/user_id)` 유니크 — "냈다"만 기록, 날짜만. 응답 행과 같은 트랜잭션에 넣되 응답 행과 잇는 값이 없다.

### 2.5 `survey_files`
`id(uuid), survey_id, response_id null, question_id, stored_name, original_name, content_type, size, uploaded_by_kind, uploaded_by_id 또는 guest_token_hash, created_at`. 디스크 `/app/files/uploads/survey/`. 형식은 기존 `sniff_type`으로 바이트 검사(이미지·PDF), "모든 파일"은 확장자 차단 목록(실행 파일)만. 제출 전 업로드 → 제출 시 response_id 연결 → 24시간 넘게 연결 안 된 파일은 cron 정리. 내려받기: 운영진(같은 기수) / 본인. 보안 헤더는 기존 `_serve()`와 동일.

### 2.6 `survey_rewards`
`id, survey_id, question_id, ledger_ids int[], member_ids int[], score, reason, given_by_user_id, given_at, cancelled_at`. 유니크 `(survey_id, question_id) WHERE cancelled_at IS NULL` → 같은 질문 두 번 지급 불가.

### 2.7 기존 테이블 변경
- `announcements.survey_id` FK null (ON DELETE SET NULL).
- 감사 로그 `_TABLE_LABELS_KO`에 새 테이블 이름 추가.
- 마이그레이션 1개: down_revision `c8d2e3f4a5b6`(현재 head).

## 3. API

### 3.1 운영진 (`require_staff`, `get_current_cohort_id`) — `/api/v1/surveys/manage`
| 메서드 | 경로 | 하는 일 |
|---|---|---|
| GET | `/` | 목록(status 필터, 응답 수/대상 수) |
| POST | `/` | 새 설문(preset_key 또는 copy_from) |
| GET | `/{id}` | 설문 전체 + 편집 중인 운영진 |
| PUT | `/{id}` | schema·설정 저장. **body에 `base_version`** → 다르면 409. 응답이 있으면 변경 분류(5장) → 확인 필요 항목이 `acks`에 없으면 409 + 영향 목록 |
| POST | `/{id}/heartbeat` | 편집 중 표시(Redis 30초) |
| POST | `/{id}/open` · `/schedule` · `/unschedule` · `/pause` · `/close` · `/reopen` | 상태 전환. open 시 snapshot 고정 + 푸시(선택). schedule = opens_at 지정 |
| POST | `/{id}/guest-uploads` | 자동 중지된 계정 없는 업로드 다시 켜기 |
| POST | `/{id}/refresh-snapshot` | 명단 다시 불러오기. 응답 0개면 통째로 새로, 있으면 대상 명단만 새로 + 새 질문 후보 추가(기존 팀·후보는 그대로) — 저장(PUT)도 시작된 설문이면 같은 일을 한다 |
| DELETE | `/{id}` | 응답 없으면 삭제, 있으면 휴지통 |
| POST | `/{id}/restore` | 휴지통에서 되살리기 |
| GET | `/{id}/results` | 요약 집계 |
| GET | `/{id}/responses?cursor` | 한 명씩(익명이면 이름 없이) |
| DELETE | `/{id}/responses/{rid}` | 응답 지우기 |
| POST | `/{id}/remind` | 미응답자에게 지금 알림 |
| GET | `/{id}/export.xlsx` | 엑셀(openpyxl 이미 있음) |
| GET | `/{id}/rewards/preview` | 질문별 미리 체크 명단(동점 표시) |
| POST | `/{id}/rewards` | 질문별 지급(한 트랜잭션) |
| DELETE | `/{id}/rewards/{reward_id}` | 지급 취소(장부 행 되돌림) |
| GET | `/{id}/files/{file_id}` | 파일 내려받기(제출된 응답에 붙은 것만, attachment·nosniff·CSP sandbox). 익명·완전 익명은 원래 이름 대신 "파일-N.확장자" |

### 3.2 응답자 (기수원 `get_current_member` / 운영진 `get_current_user`) — `/api/v1/surveys/me`
| 메서드 | 경로 | 하는 일 |
|---|---|---|
| GET | `/` | 내 설문 목록(대기/응답함/놓친) + 배너용 개수 |
| GET | `/{id}` | 설문 + 내 응답(있으면) + 후보 명단(본인 제외 적용) |
| PUT | `/{id}/response` | 제출·수정(서버가 현재 schema로 검증) |
| POST | `/{id}/files` | 파일 올리기 |

기수원·운영진 두 종류 토큰을 같은 핸들러로 받는 의존성 `get_respondent`(새)를 만든다.

### 3.3 공개 (`check_public_rate(ip, "survey")`) — `/api/v1/public/surveys/{public_token}`
| 메서드 | 경로 | 하는 일 |
|---|---|---|
| GET | `/` | audience=ANYONE 이면 설문, 아니면 `{login_required: true}` |
| PUT | `/response` | body에 `guest_token`(기기 localStorage) — 1인 1회·수정 |
| POST | `/files` | Q8 결정에 따름 |

- 로그인한 사람이 링크(`/f/{token}`)로 들어오면 프론트가 토큰 종류를 보고 응답자 API로 보낸다.
- 카톡 미리보기: `share.py`의 `_describe`에 `/f/{token}` 분기 → 설문 제목만. `_REDIRECT_JS`에도 분기(인앱 브라우저 탈출).

## 4. 응답 검증 (서버, 제출 때)
1. 상태 OPEN, closes_at 전, max_responses 미만(선착순은 survey 행 `FOR UPDATE` 잠금 후 개수 확인).
2. 대상 확인(snapshot 명단 / audience).
3. 분기를 따라 **실제로 지나간 페이지**를 계산 → 그 페이지 질문만 필수 검사. 건너뛴 페이지 답은 버린다.
4. 질문별 값 검증(선택지 ID 존재, 개수, 사람 후보 안인지 + 본인 아님, 순위 중복 없음, 글자 수·형식, 파일 소유).
5. 없는/숨긴 질문 답은 버림. 새 필수 질문 누락 → 422 + 질문 ID 목록 → 화면이 최신 설문을 다시 불러와 표시.
6. 익명 단계별 저장(2.3).

## 5. 응답이 있을 때 저장 규칙 (명세 12장 구현)
서버가 이전 schema와 새 schema를 비교해 분류:
- **자유:** 문구, 설명, 이미지, 같은 ID 선택지의 label 변경, 선택지/질문/페이지 추가, 순서, closes_at 늘리기, 알림 설정.
- **확인 필요(`acks`):** 선택지 삭제(답 남김), 질문 삭제(→ hidden), required false→true, 고르는 수 줄이기, closes_at 앞당기기, 대상 줄이기, **익명 강화**(`anonymity_strengthened` — 받은 응답도 같은 트랜잭션에서 새 익명 규칙대로 바꾼다: →익명 = anon_key 계산 후 사람 ID·이름·IP 삭제 / →완전 익명 = participations 만들고 식별값·수정 기록 삭제, 제출 시각·파일 시각을 한국 날짜 0시로. 되돌릴 수 없다).
- **막음:** type 변경, 익명 약화(완전 익명 → 익명 → 실명 방향), people/rank 명단 출처·세션 변경, team_session_id 변경.
- 응답이 0개면 분류 없이 전부 자유.
- 작성 중(DRAFT)이 아니면 저장 때도 시작 검사(`_validate_open` — 구조·사람 출처·후보 수)를 돌려 422 `{errors}`. 시작된 설문이면 snapshot 도 갱신(위 refresh-snapshot 과 같은 규칙). 마감 시각이 바뀌면 `reminded_at` 초기화.

## 6. 익명 구현 세부
- ANON: 응답 행에 사람 ID 없음. 본인 응답 찾기·수정·중복 방지는 `anon_key`. 미응답자는 서버가 대상 각각의 anon_key를 계산해 비교 — 운영진 API는 "안 낸 사람"만 내보내고 "낸 사람" 목록은 없다.
- ANON_STRICT: 응답 행에 사람 연결 값 자체가 없음. participations로 "냈다"만. 수정 불가.
- 두 익명 모두 운영진 화면·엑셀에 시각을 보여주지 않는다(날짜만). 한 명씩 보기 순서는 id(uuid) 순.
- **결과는 운영진만 본다** — 응답자용 결과 API 없음.
- **알려진 한계 (DB 수준 연결):** 완전 익명도 DB 를 직접 보는 사람(개발자·DB 접근자)은 행의 물리 순서(`ctid`)·트랜잭션 번호(`xmin`)를 participations 와 맞춰 제출 순서를 추정할 수 있다. 앱·API·엑셀로는 불가능. 행 재작성·VACUUM 으로 지우는 건 과해서 하지 않는다. 파일은 DB `created_at` 과 디스크 파일 시각(mtime)을 한국 날짜 0시로 맞춘다.

## 7. 상점
- `services/merit.py`(새): `apply_merit(db, member, delta, reason, username, session_id)` / `revert_ledger(db, ledger)` — 기존 `give_merit`(routers/ledger.py), `delete_ledger_entry` 안 로직을 옮겨 기존 엔드포인트와 같이 쓴다(동작 그대로).
- 지급 = survey_rewards 행 + Ledger(MERIT) 행들, 한 트랜잭션. Ledger.created_by는 20자라 username을 잘라 넣는다.
- 미리 체크: people(SAME_TEAM) 팀별 최다 / people(기타) 상위 N(N = count) / rank 점수 합산 상위 N, 경계 동점 플래그.
- 세션 정산과의 관계는 Q7 결정에 따름.

## 8. 알림·cron
`task_survey_tick` 5분 cron:
- SCHEDULED이고 opens_at 지난 설문 → open 처리(snapshot 고정 + 푸시).
- OPEN이고 closes_at 지난 설문 → CLOSED.
- closes_at − remind_hours 지났고 reminded_at 없음 → 미응답자 푸시.
- 휴지통 30일 지난 설문 영구 삭제(파일 포함), 24시간 넘은 미연결 파일 삭제.

푸시 payload: `{title: "새 설문 — {제목}", body, url: "/member/surveys/{id}", tag: "survey-{id}"}`.

## 9. 프론트엔드
- **운영진**
  - `pages/Announcements.tsx`: `Kind`에 `"survey"` 추가 → 설문 탭이면 `SurveyListPanel`, 오른쪽 위 버튼 "새 설문".
  - 새 페이지 `/surveys/:id/edit`, `/surveys/:id/results`.
  - 편집기: 로컬 reducer(되돌리기 스택) + 1초 디바운스 PUT(base_version). 409면 "다른 운영진이 먼저 저장" 안내 + 최신 불러오기.
  - 순서: `@dnd-kit/sortable`(설치됨). 복사: Q11. 단축키는 편집 영역 안에서만.
  - 질문 종류마다 `{Editor, Answer, Result}` 3개 컴포넌트를 한 파일에 — 편집기 미리보기와 실제 응답 화면이 같은 Answer를 써서 어긋나지 않게.
  - 차트 recharts(설치됨). 없는 shadcn 컴포넌트(switch, textarea, radio-group) 추가.
- **기수원**: `MemberAnnouncements.tsx`에 "설문" 탭, `MemberHome` 배너, 새 페이지 `/member/surveys/:id`, 임시저장 `localStorage["survey_draft:{id}"]`.
- **공개** `/f/:token` — `publicApi`, 로그인 토큰 있으면 응답자 화면으로.

## 10. 테스트·확인
- `tests/test_survey_logic.py`: 분기 경로 계산, 변경 분류, 검증, 상점 미리 체크(동점), 순위 점수.
- `scripts/check_survey_flow.py`: dev 실 HTTP — 만들기→시작→응답→익명 확인(DB에 사람 ID 없음)→수정 규칙 409→마감→상점→취소.
- 화면 QA: Playwright(dev), 컴퓨터·모바일 폭 둘 다.

## 11. 작업 순서(구현 계획에서 세분화)
1. 마이그레이션·모델·schema 검증 + 단위 테스트
2. 운영진 API(만들기·저장·상태·결과)
3. 응답 API + 익명
4. 편집기 화면(질문 종류 전부)
5. 응답 화면·공지 탭·홈 배너
6. 결과·엑셀·상점
7. 공개 링크·파일·알림 cron
8. 응답 후 수정 규칙·동시 편집
9. 전체 QA

## 12. 계정 없는 사람 공격 방어
- `check_public_rate(ip, "survey", limit=300, window=600)` — 행사장 공유 IP를 막지 않게 넉넉히. 초과 시 Redis `survey_ban:{ip}` 1시간.
- 파일: Redis 카운터 `survey_guest_up:{ip}`(1시간 100개·2GB), `survey_guest_up_total:{survey_id}`(1시간 300개, 누적 5GB) → 넘으면 `guest_uploads_blocked=true` + 감사 로그 + 편집 화면 경고. 운영진이 다시 켠다.
- 디스크 여유 20GB 미만이면 모든 계정 없는 업로드 거절(`shutil.disk_usage`).
- 업로드는 스트리밍으로 받으며 50MB 넘는 순간 끊는다(메모리에 다 올리지 않음).

## 13. 결정 기록
명세 16장 "예외 질문 답" 참고. 설계에 반영됨: 결과 운영진 전용, 시작 예약, 계정 없는 파일 허용 + 12장 방어, 상점 즉시 장부, 공지 붙이기 유지.
