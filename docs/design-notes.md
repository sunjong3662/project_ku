# Project KU 화면 적용 기준

Bootstrap 6 Alpha 2의 공식 예제를 EJS로 나누고 실제 프로젝트·할 일 데이터에 연결한다.
프로젝트 목록·상세와 작업·계정 화면에서 같은 탐색과 제목 체계를 사용한다.

## 화면 원본

- Bootstrap: `6.0.0-alpha.2`로 고정. 패키지의 CSS와 ESM bundle을 로컬에서 제공한다.
- Dashboard·Sidebars: 공통 탐색, 작은 화면의 Drawer 메뉴와 본문 구성.
- List groups: 프로젝트 목록과 할 일 목록의 항목 배치.
- Sign-in: 로그인·인증 오류 화면의 기본 컨테이너.
- 원본 태그·파일 경로와 라이선스는 `THIRD_PARTY_NOTICES.md`에 기록한다.
- 기존 SB Admin CSS와 Bootstrap 6 CSS를 함께 불러오지 않는다.

## 적용 방식

- 목록에서 이름·설명·저장소·작성일을 훑어보고 프로젝트를 열 수 있게 한다.
- 상세에서는 작업 추가와 기존 작업 조회를 먼저 보여준다.
- 완료율은 해당 프로젝트의 완료 작업 수 / 전체 작업 수로 계산한다.
  작업이 없을 때는 진행률 대신 작업 추가 안내를 표시한다.
- KU 녹색(`#075a46`)은 생성·수정·제출 버튼과 링크에 쓴다. 작업 상태는 옅은 배경의
  배지에 완료·미완료·기한 지남을 글자로 표시한다. 삭제와 연동 해제에는 위험 색상을 쓴다.
- 본문 배경은 `#fafbf9`, 카드 배경은 흰색, 기본 글자는 `#24332b`를 쓴다.
- 하위 화면은 이동 경로, 제목, 본문 순서로 읽는다. 프로젝트·작업 폼의 카드 안쪽 여백은
  모바일 16px, 768px 이상 24px로 맞춘다. 같은 입력의 도움말은 다음 필드보다 가까이 둔다.
- 기본 입력 경계에는 `border-inverse border-opacity-50`를 쓴다. 서버 검증 오류는
  `is-invalid border-danger`와 해당 필드에 연결된 오류 메시지로 표시한다.
- KU 로고와 기존 한글 시스템 글꼴을 유지한다. 외부 폰트는 필수로 하지 않는다.
- 화면의 간격·상태 표현에는 Bootstrap 6 컴포넌트와 유틸리티를 사용한다.
- 모바일에서는 메뉴를 Drawer로 접고 상세 정보를 세로로 배치한다.
  작업 수정 폼은 표 대신 라벨과 입력칸을 묶어 가로 스크롤 없이 사용하게 한다.
- 세션·소유권·CSRF·기존 폼 필드와 라우터는 유지한다.
- 상단 사진·닉네임을 누르면 내 프로필·로그아웃 메뉴가 열린다. 방향키로 이동하고
  Escape나 바깥 클릭으로 닫을 수 있다. 로그아웃은 CSRF가 포함된 POST 요청을 사용한다.
- 프로필 사진은 검증한 Discord ID·아바타 해시로만 CDN 주소를 만든다.
  애니메이션 해시는 GIF, 일반 해시는 PNG로 표시하며 로딩 실패 시 이름 첫 글자를 쓴다.

## 검토 기준

프로필 설정은 기존 Dashboard의 본문과 List groups의 체크 항목 배치를 사용한다.
편집 폼·미리보기·계정 연동을 구분하고, 작은 화면에서는 미리보기를 먼저 보여준다.
배너는 단색 3종으로 고르며 사진·이름·소개·관심 분야가 중심이 된다.
편집 중인 내용은 브라우저에서 즉시 미리보고, 저장한 프로필은 별도 화면에서 확인한다.
공개 여부와 대표 프로젝트 선택 항목에서 실제 공개되는 정보를 안내한다.
간격과 반응형 구성에는 `ku-owl-design`의 spacing-system·layout-grid 지침을 적용했다.

화면 구성에는 로컬 `ku-owl-design`의 계층·간격·읽기 순서 지침을 적용했다.
버전 전환은 Bootstrap의 `bootstrap-v5-v6-migration` 지침과 실제 Alpha 2 배포 파일을 대조했다.
공식 원본에서 가져온 구조를 한글과 프로젝트 기록 흐름에 맞게 조정한다.

여백과 색상을 검토할 때는 목록·폼·상세의 실제 렌더링을 변경 전후로 비교한다.
완료·지연·오류처럼 기본 화면에서 보이지 않는 상태도 확인한다.
이번 점검에는 Anthropic의 디자인 지침을 사용했다. [frontend-design 스킬](https://skills.sh/anthropics/skills/frontend-design)

여백을 정할 때는 다음 세 가지 기준을 함께 적용한다.

- 입력과 도움말은 8px, 도움말과 오류는 4px 떨어뜨린다.
  독립된 필드 사이는 좁은 화면에서 16px, 넓은 화면에서 24px를 둔다.
  [Visual Design Foundations](https://skills.sh/wshobson/agents/visual-design-foundations)
- 화면이 좁아지면 마감 안내와 제출 버튼을 다음 줄로 배치한다. 카드 제목과 표 내용은
  화면 너비가 달라져도 같은 왼쪽 정렬선에서 시작한다.
  [Responsive Design](https://skills.sh/wshobson/agents/responsive-design)
- 커밋 선택 행의 체크박스, 라벨, 둘 사이 여백은 하나의 클릭 영역으로 묶는다.
  방향키로 저장소를 탐색할 때 검색창과 메뉴 경계가 포커스 선을 가리지 않게 한다.
  [Web Design Guidelines](https://skills.sh/vercel-labs/agent-skills/web-design-guidelines)

프로젝트에 같은 스킬을 설치하는 명령은 다음과 같다.

```sh
npx skills add anthropics/skills --skill frontend-design --agent codex
npx skills add wshobson/agents --skill visual-design-foundations responsive-design --agent codex
npx skills add vercel-labs/agent-skills --skill web-design-guidelines --agent codex
```

## 여백과 색상 점검 결과

밝은 테마의 EJS 화면 12개를 예시 데이터로 렌더링했다. Chromium에서 320px·390px·1440px로
일반·오류·펼침 상태를 확인했고, 45개 조합 모두 가로 스크롤 없이 표시됐다.

| 항목 | 수정 전 | 수정 후 |
| --- | ---: | ---: |
| 작업 완료 배지의 글자 대비 | 2.82:1 | 9.11:1 |
| 작업 기한 지남 배지의 글자 대비 | 4.42:1 | 10.62:1 |
| 기본 입력 테두리와 흰 배경 대비 | 1.63:1 | 3.36:1 |
| 오류 입력 테두리와 흰 배경 대비 | 2.27:1 | 4.42:1 |
| 프로젝트명 입력과 도움말 사이 | 0px | 8px |

키보드로 프로젝트와 작업 제목에 이동하면 포커스 테두리가 카드 안에 보인다.
행 가운데와 네 가장자리 안쪽을 눌렀을 때도 같은 상세 화면 링크가 선택되는지 확인했다.

320px·390px·768px·992px·1440px에서 여백을 다시 측정한 결과는 다음과 같다.

| 항목 | 수정 전 | 수정 후 |
| --- | ---: | ---: |
| 스크럼 보고 도움말과 다음 주 계획 필드 사이 | 34px | 16px, 768px 이상 24px |
| 프로젝트 폼의 오류와 도움말 사이 | 0px | 4px |
| 작업 상세 카드의 제목과 표 첫 열의 왼쪽 정렬 차이 | 12px | 0px |
| 모바일 프로젝트 상세의 ‘전체 보기’ 클릭 높이 | 약 21px | 약 45px |

커밋 선택 행에서는 체크박스·텍스트·빈 여백을 각각 눌러 한 항목만 한 번 바뀌는지 확인했다.
저장소 메뉴에서는 처음과 마지막 옵션 사이를 키보드로 왕복하며 포커스 표시를 확인했다.

Bootstrap 배포본의 지원 범위는 Chrome·Edge 138+, Firefox 147+, Safari 26+다.
