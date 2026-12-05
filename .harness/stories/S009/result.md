# S009 — 빈 줄에서 `/`로 표·코드 블록·콜아웃·날짜를 넣고, 표와 콜아웃이 꾸며져 보이며, 그 색과 여백을 설정에서 바꾼다

## 한 일
- 빈 줄에서 `/`를 치면 커서 아래에 메뉴가 뜬다: 표·코드 블록·콜아웃 다섯(참고·팁·중요·주의·경고)·오늘 날짜, 선 아래에 제목 1~3·목록·할 일·인용·구분선. 이어 치면 이름·영문 검색어로 걸러지고, ↑↓·Enter·Tab·마우스로 고르며, ⌘Z 한 번에 `/…`로 돌아간다. 포커스는 편집기에 남고, 자리가 없으면 줄 위에 뜨며 편집 영역을 넘지 않는다.
- 표는 커서가 밖에 있으면 머리 줄에 바탕이 깔린 표로 보이고(정렬·칸 안의 굵게·코드·링크, `\|` → `|`), 넓으면 표만 가로로 스크롤된다. 칸을 누르거나 ↑↓로 들어오면 원문으로 바뀌고, 노트 안 찾기의 지금 일치가 표 안이면 원문으로 열린다.
- `> [!NOTE]`처럼 시작하는 인용 블록은 종류 색을 섞은 바탕의 상자로, 첫 줄은 아이콘과 이름표로 보인다(커서 줄만 원문). 메뉴로 넣든 손으로 치든 같다.
- 설정 → `글`에 구역 `표·콜아웃`(콜아웃 종류별 색 다섯, 바탕 진하기, 표 머리 줄 바탕·선·칸 여백)이 생겼고 예시 글에 표와 `주의` 콜아웃이 보인다.

## 결정과 한계
- 자동 진행. 화면은 designer가 Chrome에서 재 design.md와 같음을 확인했지만, 동작(칸 클릭 자리, ↑↓ 드나들기, ⌘+클릭, 표 아래 줄 클릭)은 QA를 고르지 않아 브라우저 미확인이고, 실제 앱의 한글 조합 중 `/표` Enter(완료 조건 13)는 사람 확인이 남았다.
- 반영하지 않은 지적: R8(`/table` 중간으로 커서를 옮긴 뒤 고르면 줄 끝까지 바뀐다, 계획이 정하지 않은 동작). 리뷰 요청 3회 한도를 모두 썼고 마지막 검토에서 지적은 없었다.

## 바뀐 파일
- 새 파일: `src/editor/slash.ts`, `src/editor/table.ts`, `src/components/SlashMenu.tsx`, `src/components/blockIcons.ts`
- 고친 파일: `src/editor/livePreview.ts`, `src/editor/Editor.tsx`, `src/settings/schema.ts`, `src/components/settings/SettingsPreview.tsx`, `src/styles/{tokens,editor,overlay,settings}.css`

<!-- c2h:stats {"rounds":3,"max":3,"qa":false,"basis":"reviewed","checks":["reviewer","designer"]} -->

<!-- c2h:sealed 20261205T091613987000Z-bd0fd31decdc -->
