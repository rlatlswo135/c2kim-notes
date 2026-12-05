# S007 — 앱이 Mindleaf로 뜨고, 노트 저장소가 mindleaf-notes로 만들어지며, 첫 실행 안내에 움직이는 무대가 생기고 앱 아이콘이 바뀌었다

## 한 일
- 화면·메뉴(`Mindleaf 종료`)·창과 문서 제목·시작하기 노트의 이름을 `Mindleaf`로 바꿨다. 노트 폴더는 `문서/Mindleaf/`(`_local`, `<계정>/mindleaf-notes`), 저장소는 비공개 `mindleaf-notes`, 설정 폴더는 `.mindleaf`다.
- 앱 식별자 `com.mindleaf.notes`와 키체인 이름을 바꿔 새 앱은 첫 실행 안내부터 시작한다. 옛 폴더·`vaults-test`·옛 연결 정보는 읽지도 옮기지도 지우지도 않는다.
- 첫 실행 안내 위쪽 216px에 무대를 두었다. 장마다 장면(노트 창 → 저장소 → 테마 석 장 → 체크)이 바뀌고, 가지의 잎은 앞으로 넘길 때마다 늘어 넉 장이 된다. 연결 코드는 무대 가운데에 크게 놓이고 누르면 복사된다. 실패하면 저장소 장면이 멈춘다. 동작 줄이기에서는 아무것도 움직이지 않는다.
- 앱 아이콘을 강조색 둥근 사각에 종이색 선 잎 한 장으로 바꿨다(원본 `src-tauri/icons/app-icon.svg`).

## 결정과 한계
- 브라우저 검증은 designer가 화면 대조로 했고 QA는 검토 역할로 고르지 않았다(검토 생략(사용자 선택): qa).
- 좁은 창 경계는 design.md의 `max-width: 30rem`을 따랐다(story.md의 '480px 미만'과 글자로 다름).
- 실제 앱의 이름·아이콘·새 저장소·잎 흔들림(완료 조건 7~11)은 사용자가 `Mindleaf.app`에서 확인했다.

## 바뀐 파일
- `src/components/OnboardingStage.tsx`(새), `src/components/Onboarding.tsx`, `src/components/GithubFlow.tsx`, `src/styles/onboarding.css`, `src/styles/tokens.css`
- 이름: `src-tauri/src/*.rs`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `index.html`, `src/connect/fakeConnection.ts`, `src/store/seed.ts` 외
- `src-tauri/icons/`

<!-- c2h:stats {"rounds":2,"max":3,"qa":false,"basis":"reviewed","checks":["reviewer","designer"]} -->

<!-- c2h:sealed 20261205T005702667000Z-68759cdeaadb -->
