# S010 — 스크린샷을 붙여 넣거나 그림을 끌어다 놓으면 노트 폴더의 `.attachments`에 저장되고 본문에 그림으로 보인다

## 한 일
- 그림만 든 클립보드(스크린샷)를 ⌘V로 붙이거나, Finder의 그림 파일을 편집 영역에 끌어다 놓거나, 슬래시 메뉴 `표` 아래의 `이미지`로 고르면 노트 폴더 맨 위의 숨김 폴더 `.attachments`에 `2026-12-05-143012-a1b2.png` 모양의 새 이름으로 저장되고 본문에 `![](/.attachments/…)` 한 줄이 들어간다. PNG·JPEG·GIF·WebP를 내용으로 가리고 10MB까지 받는다. 넣지 못하면 알림 하나가 뜬다. 여러 장은 저장이 끝난 뒤 한 번에 들어가고 ⌘Z 한 번에 빠진다.
- 들어가는 자리: 빈 줄은 그 줄, 글 줄은 바로 아래, 목록·인용·콜아웃·표·코드 블록·밑줄형 제목은 그 덩어리 아래에 빈 줄 하나를 두고. 끄는 동안 놓일 자리에 2px 강조선이 선다. 글자가 함께 든 클립보드는 지금처럼 글자만 붙는다.
- 한 줄에 그림 문법 하나만 있으면 그 줄이 그림으로 보인다(노트 폴더 기준 경로, 노트 기준 상대 경로, 웹 주소). 커서가 그 줄에 오면 원문 줄이 그림 위에 나타나고 그림은 남는다. ↑↓로도 들어간다. 읽는 중·읽지 못함은 글 한 줄이다. 노트 폴더 밖, `.attachments` 말고 다른 숨김 경로, 링크를 거친 경로는 읽지 않는다.
- 합치기(S006)가 `.attachments`의 그림도 노트와 같은 규칙으로 저장소 폴더에 복사하고 같은 커밋에 담는다. 브라우저 모드는 메모리에 그림을 두고 시드 그림 `/.attachments/seed.png`가 있다.

## 결정과 한계
- 자동 진행. QA를 고르지 않아 브라우저 자동 확인은 없었다(designer가 브라우저 모드 화면을 직접 조작해 design.md와 같음을 확인). 실제 앱 확인(완료 조건 10~14)은 사용자가 직접 보고 완료를 골랐다(항목별 기록 없음).
- 리뷰 요청 3회 한도를 다 썼고, 마지막 지적 R10·R11(붙여넣기 글자 대체의 범위·줄바꿈)은 재리뷰 없이 executor 검증으로 고쳤다. 글 줄의 선택색이 토큰과 다른 것은 이 스토리 전부터라 두었다.

## 바뀐 파일
- 새 파일: `src-tauri/src/attachments.rs`, `src/store/images.ts`, `src/editor/image.ts`, `src/editor/imageInsert.ts`
- 고친 파일: `src-tauri/src/{commands,lib,merge}.rs`, `src/store/{types,tauriStore,memoryStore,seed}.ts`, `src/editor/{livePreview,slash}.ts`, `src/editor/Editor.tsx`, `src/components/{blockIcons.ts,Toast.tsx}`, `src/session/useNoteSession.ts`, `src/styles/editor.css`, `src/App.tsx`

<!-- c2h:stats {"rounds":3,"max":3,"qa":false,"basis":"verified_fixes","checks":["reviewer","designer"]} -->

<!-- c2h:sealed 20261205T111403756000Z-87075d3e7570 -->
