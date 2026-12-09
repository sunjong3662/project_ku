# Project: KU

Discord로 로그인하고 팀원과 프로젝트·작업·스크럼을 관리하며 GitHub 커밋을 작업에 연결하는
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
공동 작업 저장·구성원 탈퇴·프로젝트 삭제는 여러 문서를 한 트랜잭션으로 변경하므로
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
| GET | `/projects` | 내가 만들거나 참여한 프로젝트 목록 |
| GET | `/project` | 새 프로젝트 폼 |
| POST | `/project` | 프로젝트 생성 |
| GET | `/project/:id` | 프로젝트 상세 |
| GET | `/project/:id/edit` | 수정 폼 |
| PUT | `/project/:id` | 프로젝트 수정 |
| DELETE | `/project/:id` | 프로젝트 삭제 |
| GET | `/project/:id/tasks` | 참여한 프로젝트의 공동 작업 목록 |
| GET·POST | `/project/:id/task` | 작업 생성 폼과 저장 |
| GET·PUT·DELETE | `/task/:id` | 작업 상세·수정·삭제 |
| GET | `/task/:id/edit` | 작업 수정 및 브랜치별 커밋 선택 |
| GET | `/task/:id/photo` | 참여한 프로젝트의 작업 사진 |
| GET | `/project/:id/commits?branch=이름` | 참여한 프로젝트의 커밋 JSON |
| GET | `/project/:id/members` | 구성원과 초대 관리 화면 |
| POST | `/project/:id/invite` | 소유자가 7일짜리 초대 링크 생성·교체 |
| POST | `/project/:id/invite/revoke` | 소유자가 초대 링크 폐기 |
| GET·POST | `/invite/:token` | 로그인 후 초대 확인·참여 수락 |
| POST | `/project/:id/members/:userId/remove` | 소유자가 참여자 내보내기 |
| POST | `/project/:id/leave` | 참여자 본인 탈퇴 |
| GET·POST | `/project/:id/scrum` | 주간 스크럼 조회·작성 |
| GET | `/project/:id/scrum/:scrumId/edit` | 본인 스크럼 수정 폼 |
| PUT·DELETE | `/project/:id/scrum/:scrumId` | 본인 스크럼 수정·삭제 |
| GET | `/project/:id/events` | 참여자에게 프로젝트 변경 알림을 보내는 SSE 연결 |
| GET | `/project/:id/live` | 참여 권한을 확인한 최신 작업·스크럼·진행도 |

프로젝트 HTML 폼에서는 POST와 숨은 `_method` 값으로 PUT·DELETE 라우트를 사용한다.
작업 폼은 POST 쿼리의 `_method`를 사용한다.
쓰기 요청에는 세션과 연결된 `_csrf` 값이 필요하다.

- 프로젝트 소유자는 로그인 세션에서 정한다. 소유자와 참여자는 작업·메모·사진·스크럼을
  함께 조회하며, 프로젝트 설정·삭제·초대·다른 구성원 내보내기는 소유자만 할 수 있다.
- 소유자는 구성원 화면에서 초대 링크를 만든다. 상대가 링크를 열고 Discord로 로그인한 뒤
  참여를 수락하면 같은 프로젝트가 상대의 목록에도 나타난다. 링크 열기만으로 참여하지 않는다.
  소유자 외 참여자는 최대 50명이며 링크는 7일 후 만료된다. 새 링크 생성·폐기 시 이전 링크는 무효다.
  프로젝트에는 초대 토큰의 해시만 저장하고, 생성한 링크는 소유자의 현재 세션에서 다시 볼 수 있다.
- 작업 담당자는 현재 구성원 중 한 명 또는 미지정으로 선택한다. 참여자는 공동 작업의
  생성·수정·완료·삭제를 할 수 있다. 탈퇴·내보내기 후에는 접근과 담당 배정이 해제되며
  기존 작업과 스크럼 기록은 남는다. 내보낼 때는 이전 초대 링크도 폐기한다.
- 스크럼은 한국 날짜 기준으로 한 일·다음 할 일·막힌 점을 남기고 월~일 단위로 조회한다.
  세 항목 중 하나 이상 입력하며, 같은 날짜에도 여러 기록을 남길 수 있다.
  다른 구성원의 기록은 읽기만 하고 본인이 작성한 기록만 수정·삭제한다.
- 상세의 진행률은 전체 공동 작업 중 완료 작업의 비율이다. 프로젝트 화면을 열어두면
  다른 구성원의 작업·스크럼 변경과 진행도가 새로고침 없이 반영된다.
  작성 중인 메모·스크럼·사진 선택은 유지한다. 같은 기록이 다른 창에서 수정되면
  최신 기록을 별도 탭에서 확인하도록 안내하며 저장 시 기존 버전 검사를 유지한다.
  연결이 끊기면 재연결하고 최신 기록을 다시 받는다. 숨겨둔 탭은 돌아왔을 때 갱신한다.
  JavaScript를 끈 환경에서는 페이지를 다시 열어 변경 사항을 확인한다.
- 제목은 필수이며 100자까지, 설명은 2000자까지 입력할 수 있다.
- 프로젝트 생성·수정 화면에서 사용자 정의 항목을 최대 10개 추가한다.
  이름은 40자, 문자열 값은 300자까지이며 자료형은 문자열·숫자·참/거짓·날짜 중에서 고른다.
  숫자와 불리언은 해당 자료형으로, 날짜는 시간 없는 달력 날짜를 UTC 자정의 Date로 저장한다.
  숫자는 유한한 값만 받으며 정수는 JavaScript의 안전한 정수 범위를 사용한다.
  소수는 JavaScript Number의 정밀도를 따르며, 변환 중 0이 되는 너무 작은 수는 거부한다.
  값은 비워둘 수 있고 항목 이름은 중복할 수 없다. 소유자가 편집하고 프로젝트 구성원이 조회한다.
  상세 화면의 추가 정보도 실시간으로 갱신되며, 공개 프로필에는 자동으로 공개하지 않는다.
  기존 프로젝트는 추가 항목 없이 계속 사용할 수 있다.
- GitHub 연결은 선택 사항이다. 이전에 저장한 HTTPS 저장소 주소도 읽는다.
- 작업 수정 화면에서 브랜치를 선택하면 서버가 최신 커밋 최대 100개를 조회해
  체크박스 목록을 렌더링한다. 브랜치를 바꾸면 목록만 갱신되어 작성 중인 메모와
  첨부 사진이 유지된다. JavaScript를 꺼도 ‘커밋 조회’ 버튼으로 선택할 수 있다.
- 새 사진은 최대 5 MiB까지 작업 문서에 저장한다. 기존 사진은 Compose에서
  읽기 전용으로 마운트한 `public/uploads`에서 권한을 확인한 뒤 제공한다.
- 프로젝트를 삭제하면 해당 프로젝트의 작업·DB에 저장된 사진·스크럼도 함께 삭제된다.
- 프로젝트 목록에서 이름·설명을 검색하고 최신 생성순·오래된 생성순·이름순으로 정렬할 수 있다.
  검색 조건을 유지한 채 한 페이지에 9개씩 조회한다. 주소의 `q`, `sort`, `page`로도 접근할 수 있다.
- 생성·수정 폼은 오류가 난 항목에 안내를 표시하고 입력한 내용을 유지한다.
  프로젝트명과 설명의 입력 글자 수도 확인할 수 있다.
- 내 프로필에서 표시 이름·소개(160자)·관심 분야(최대 5개)·HTTPS 링크·배너 색을 설정한다.
  표시 이름을 비워두면 Discord 이름을 사용하며 사진은 Discord 계정에서 가져온다.
- 프로필은 기본 비공개다. 대표 프로젝트는 본인 소유 중 최대 3개를 선택하고,
  공개 설정을 저장하면 공유 링크가 나타난다. 공개 화면에는 소개 항목과 선택한
  프로젝트의 이름·설명·저장소 주소만 표시한다. 공개 해제 후에는 링크가 404를 반환한다.
  참여한 다른 소유자의 프로젝트는 대표 프로젝트로 공개할 수 없다.
- 프로젝트 참여는 GitHub 저장소 권한을 부여하지 않는다. 커밋 조회·선택에는 각 사용자가
  연결한 GitHub 계정의 권한을 사용하며, 소유자의 GitHub 토큰을 공유하지 않는다.
- 브라우저에서 Discord 인증에 실패하면 안내 화면에서 새 로그인 요청을 시작할 수 있다.
  JSON을 요청한 클라이언트에는 기존 오류 JSON을 반환한다.

## 확인 명령

```sh
npm test
npm run build
docker compose build
```

자동 테스트는 외부 Discord·Atlas 대신 테스트용 모델과 세션 저장소를 사용한다.
실제 로그인·DB 연결은 로컬 서버에서 따로 확인한다.
프로젝트 사용자 정의 항목은 자료형 보존, 잘못된 값·중복·길이 제한, 기존 요청과의 호환성,
소유자 편집·구성원 조회, 실시간 표시와 공개 프로필의 정보 제외를 확인한다.
협업 테스트는 소유자·참여자·외부인의 접근, 초대 만료·폐기, 공동 작업과 담당자,
작성자별 스크럼 권한, 탈퇴·삭제의 정리 동작을 분리된 데이터로 확인한다.
실시간 테스트는 저장 성공 후 알림, 실패·트랜잭션 취소 시 미전송, 재연결 후 최신 조회와
로그아웃·참여 종료 후 기존 연결의 접근 차단을 확인한다.

## 실시간 연결과 배포

브라우저의 EventSource로 변경 알림을 받고 권한을 확인한 최신 화면 조각을 조회한다.
알림에는 사용자·작업 내용을 담지 않으며, 연결 중에도 15초마다 세션과 참여 상태를 확인한다.
참여 상태가 해제되면 조회 영역을 비우고 작성 중인 입력을 남긴 채 저장을 중지한다.

현재 변경 알림은 Node 프로세스의 메모리에서 관리하므로 서버 프로세스 하나로 실행한다.
여러 프로세스·인스턴스로 늘리거나 앱 밖에서 DB를 수정하는 경우에는 공통 알림 경로가 필요하다.
프록시에서는 SSE 응답을 버퍼링하지 않고 연결 제한 시간을 heartbeat 간격보다 길게 설정한다.
이 응답은 `X-Accel-Buffering: no`를 사용한다. 최신 코드의 운영 프록시·라즈베리파이 검증은 별도다.
SSE 동작은 [MDN의 사용 안내](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)를 참고했다.

## 화면 출처

화면 골격은 Bootstrap 6 Alpha 2의 Dashboard·Sidebars·List groups·Sign-in
공식 예제를 EJS로 나누어 사용한다. Bootstrap은 `6.0.0-alpha.2`로 고정하고
CSS·JavaScript는 설치한 패키지에서 로컬로 제공한다.
출처와 라이선스는 `THIRD_PARTY_NOTICES.md`, 프로젝트에 맞춘 스킬 적용 기준은
`docs/design-notes.md`에 기록한다.

## 작업 기록

간트차트용 실제 작업 일자와 검증 근거는 `docs/work-log.md`에 기록한다.
날짜는 한국 시간을 기준으로 하고, 계획·구현·실연동 검증·배포를 구분한다.
