# Project: KU

Discord로 로그인하고 내 프로젝트와 작업을 관리하며 GitHub 커밋을 작업에 연결하는
Express·TypeScript·MongoDB·EJS 웹앱이다.

## 로컬 실행

```sh
npm ci
```

`.env.example`을 `.env`로 복사하고 Atlas 연결 주소, DB 이름, 세션 비밀값,
Discord Client ID·Secret을 채운다. `.env`와 개인 시크릿 파일은 커밋하지 않는다.

```dotenv
PORT=3000
NODE_ENV=development
MONGODBURI=Atlas에서_복사한_연결문자열
MONGODB_DB_NAME=project_ku_dev
SESSION_SECRET=충분히_긴_무작위_문자열
SESSION_COOKIE_NAME=projectku.sid
DISCORD_CLIENT_ID=애플리케이션_ID
DISCORD_CLIENT_SECRET=클라이언트_시크릿
DISCORD_REDIRECT_URI=http://localhost:3000/auth/discord/callback
```

Discord Developer Portal의 OAuth2 Redirects에 위 콜백 주소를 정확히 등록하고,
Atlas에서는 실행할 컴퓨터의 IP 접근과 DB 사용자 권한을 설정한다.
작업 생성과 프로젝트 삭제는 여러 문서를 한 트랜잭션으로 변경하므로
로컬 MongoDB로 실행할 때도 replica set 구성이 필요하다.

GitHub 저장소를 연결하려면 `.env.example`의 `GITHUB_CLIENT_ID`,
`GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI`를 채우고 GitHub OAuth App에
같은 콜백 주소를 등록한다. 프로필 화면에서 GitHub 계정을 연결할 수 있다.

```sh
npm run dev
```

브라우저에서 `http://localhost:3000`을 연다. 배포할 때는 실제 HTTPS 서비스
주소를 콜백에 등록하고 서버의 `.env`에 같은 값을 사용한다.
프록시에서 HTTPS를 종료한다면 `TRUST_PROXY`에 신뢰할 프록시의 IP 또는
CIDR를 지정하고 해당 프록시가 `X-Forwarded-Proto`를 덮어쓰도록 설정한다.

## 화면과 기능

| 메서드 | 주소 | 기능 |
| --- | --- | --- |
| GET | `/login` | Discord 로그인 화면 |
| GET | `/auth/discord` | 로그인 시작 |
| GET | `/auth/discord/callback` | 계정 확인과 세션 저장 |
| POST | `/logout` | 로그아웃 |
| GET·POST | `/profile` | 내 프로필 편집과 저장, 계정 연동 |
| GET | `/profile/preview` | 로그인한 본인의 저장된 프로필 미리보기 |
| GET | `/u/:id` | 공개 설정을 켠 사용자의 프로필 |
| GET | `/projects` | 내 프로젝트 목록 |
| GET | `/project` | 새 프로젝트 폼 |
| POST | `/project` | 프로젝트와 전체 주차의 작업 생성 |
| GET | `/project/:id` | 프로젝트 상세 |
| GET | `/project/:id/edit` | 수정 폼 |
| PUT | `/project/:id` | 프로젝트 수정 |
| DELETE | `/project/:id` | 프로젝트 삭제 |
| GET | `/project/:id/tasks` | 소유한 프로젝트의 작업 목록 |
| GET·POST | `/project/:id/task` | 작업 생성 폼과 저장 |
| GET·PUT·DELETE | `/task/:id` | 작업 상세·수정·삭제 |
| GET | `/task/:id/edit` | 작업 수정 및 브랜치별 커밋 선택 |
| GET | `/task/:id/photo` | 소유한 작업의 사진 |
| GET | `/task/:id/attachment` | 소유한 작업의 첨부 파일 다운로드 |
| GET | `/project/:id/commits?branch=이름` | 소유한 프로젝트의 커밋 JSON |

프로젝트 HTML 폼에서는 POST와 숨은 `_method` 값으로 PUT·DELETE 라우트를 사용한다.
작업 폼은 POST 쿼리의 `_method`를 사용한다.
쓰기 요청에는 세션과 연결된 `_csrf` 값이 필요하다.

- 프로젝트 소유자는 로그인 세션에서 정하고, 목록·조회·수정·삭제에도 확인한다.
- 제목은 필수이며 100자까지, 설명은 2000자까지 입력할 수 있다.
- GitHub 연결은 선택 사항이다. 이전에 저장한 HTTPS 저장소 주소도 읽는다.
- 작업 수정 화면에서 브랜치를 선택하면 서버가 최신 커밋 최대 100개를 조회해
  체크박스 목록을 렌더링한다. 브랜치를 바꾸면 목록만 갱신되어 작성 중인 메모와
  첨부 자료가 유지된다. JavaScript를 꺼도 ‘커밋 조회’ 버튼으로 선택할 수 있다.
- 작업에는 스크린샷 한 장과 별도 파일 한 개를 각각 최대 5 MiB까지 저장할 수 있다.
  작업 상세에서 스크린샷을 확인하고 첨부 파일을 내려받을 수 있다. 이전 버전의 사진은 Compose에서
  읽기 전용으로 마운트한 `public/uploads`에서 권한을 확인한 뒤 제공한다.
- 프로젝트를 삭제하면 해당 프로젝트의 작업·첨부 자료와 과거에 제출한 주간 보고 기록도 함께 삭제된다.
- 프로젝트 목록에서 이름·설명을 검색하고 최신 생성순·오래된 생성순·이름순으로 정렬할 수 있다.
  검색 조건을 유지한 채 한 페이지에 9개씩 조회한다. 주소의 `q`, `sort`, `page`로도 접근할 수 있다.
- 생성·수정 폼은 오류가 난 항목에 안내를 표시하고 입력한 내용을 유지한다.
  프로젝트명과 설명의 입력 글자 수도 확인할 수 있다.
- 내 프로필에서 표시 이름·소개(160자)·관심 분야(최대 5개)·HTTPS 링크·배너 색을 설정한다.
  표시 이름을 비워두면 Discord 이름을 사용하며 사진은 Discord 계정에서 가져온다.
- 프로필은 기본 비공개다. 대표 프로젝트는 본인 소유 중 최대 3개를 선택하고,
  공개 설정을 저장하면 공유 링크가 나타난다. 공개 화면에는 소개 항목과 선택한
  프로젝트의 이름·설명·저장소 주소만 표시한다. 공개 해제 후에는 링크가 404를 반환한다.
- 브라우저에서 Discord 인증에 실패하면 안내 화면에서 새 로그인 요청을 시작할 수 있다.
  JSON을 요청한 클라이언트에는 기존 오류 JSON을 반환한다.

### 주차별 작업 계획

프로젝트를 만들 때 총 기간을 1~52주로 정하고 모든 주차에 작업을 하나 이상 입력한다.
각 주차에 **+ 추가** 또는 Enter로 작업을 최대 20개까지 담을 수 있으며, 제목은 100자까지다.
목록에 작업이 하나만 남았을 때는 새 작업을 추가한 뒤 기존 작업을 삭제할 수 있다.
프로젝트를 생성하면 모든 주차의 작업이 작업 목록에 추가된다. 한국 시간으로 수요일에 프로젝트를 만들면
첫 마감은 다음 수요일이 시작되는 자정(00:00)이고, 이후 매주 수요일 자정에 주차가 바뀐다.
이미 생성한 프로젝트도 각 주차에 작업을 최소 하나 남겨야 한다. 마지막 작업은 상세 화면에서 내용을 수정할 수 있다.

프로젝트 메인의 **이번 주 스크럼**에서는 **이번 주 작업**과 **다음 주 작업**을 함께 본다.
주차가 지정된 작업은 해당 주차에, 일반 작업은 마감 시각이 속한 주차에 표시한다.
**전체 작업 보기**에서는 1주차부터 오름차순으로 작업을 모아 보며, 주차를 지정하지 않은 작업은 마지막에 표시한다.

작업 상세의 **작업 완료 / 수정**에서 완료하려면 스크린샷 한 장이 필요하다.
스크린샷과 함께 GitHub 커밋을 하나 이상 선택하거나 별도 파일을 첨부한다.
이미 저장한 자료도 인정하며 미완료 상태에서는 자료를 나중에 추가할 수 있다.
마감 기한을 넘겨 완료하려면 작업 메모를 작성해야 한다. 이미 작성한 메모도 사용할 수 있다.
완료하면서 마감 기한도 수정하면 기존 기한과 새 기한 중 이른 시각을 기준으로 한다.
늦게 완료한 작업은 상세 화면과 작업 목록에 **마감 후 완료**로 표시한다. 이후 기한을 바꿔도
완료 당시의 판정은 유지되며, 작업을 다시 열고 완료하면 새로 판정한다.

## 확인 명령

```sh
npm test
npm run build
docker compose build
```

자동 테스트는 외부 Discord·Atlas 대신 테스트용 모델과 세션 저장소를 사용한다.
실제 로그인·DB 연결은 로컬 서버에서 따로 확인한다.

## 화면 출처

화면 골격은 Bootstrap 6 Alpha 2의 Dashboard·Sidebars·List groups·Sign-in
공식 예제를 EJS로 나누어 사용한다. Bootstrap은 `6.0.0-alpha.2`로 고정하고
CSS·JavaScript는 설치한 패키지에서 로컬로 제공한다.
출처와 라이선스는 `THIRD_PARTY_NOTICES.md`, 프로젝트에 맞춘 스킬 적용 기준은
`docs/design-notes.md`에 기록한다.

## 작업 기록

간트차트용 실제 작업 일자와 검증 근거는 `docs/work-log.md`에 기록한다.
날짜는 한국 시간을 기준으로 하고, 계획·구현·실연동 검증·배포를 구분한다.
