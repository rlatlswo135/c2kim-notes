# S011 — 접는 글을 메뉴로 넣어 제목 한 줄로 접고, 각주를 ⌥⌘F로 넣어 번호로 보고 설명과 오간다

## 한 일
- 줄 맨 앞의 `<details>`(`<details open>`)부터 같은 깊이의 `</details>`까지가 접는 글이다. 커서가 여는 줄·닫는 줄에 없으면 화살표 단추와 `<summary>` 제목 한 줄로 보이고, 펴진 내용은 20px 들여쓰기와 왼쪽 1px 세로선으로 보인다. 단추로 접고 펴도 문서는 바뀌지 않는다(저장·되돌리기 밖, 노트를 다시 열면 원문의 `open`을 따른다). 제목을 누르면 원문이 드러난다. 화살표 키는 접힌 내용을 건너뛰고, 검색 결과·노트 안 찾기·목차·되돌리기로 접힌 내용에 들어가면 펴진다. 중첩은 바깥 것만 접고, 코드 블록 안의 줄은 세지 않는다.
- 슬래시 메뉴 `코드 블록` 아래에 `접는 글`(토글·fold·details)이 생겼다. `제목`이 선택된 여섯 줄이 펴진 채로 들어간다.
- `[^이름]`과 줄 맨 앞의 `[^이름]: ` 설명 줄이 짝을 이루면 참조는 처음 나온 순서의 강조색 위첨자 번호, 설명 줄은 번호가 걸린 보조 글자색 줄로 보인다(묶음 첫 줄 위에 짧은 선). 표 칸 안의 참조도 같은 번호로 그린다. 코드 안의 것과 짝이 없는 것은 원문이다.
- 번호를 ⌘+클릭하면 참조와 설명 사이를 오간다(커서 줄의 원문, 표 칸의 번호도). 번호에 0.5초 올리면 설명이 말풍선으로 뜬다.
- ⌥⌘F(Windows·Linux는 Ctrl+Alt+F)로 커서 자리에 `[^n]`(가장 큰 숫자 이름 + 1), 문서 맨 아래에 `[^n]: ` 줄을 넣고 그 줄로 간다. 설명 줄에서 누르면 첫 참조 뒤로 돌아간다. ⌘Z 한 번에 둘 다 빠진다. 물리 키로 듣고, 한글 조합 중이면 조합이 끝난 뒤 넣는다.

## 결정과 한계
- 자동 진행. 선택이 접는 글의 여는 줄·닫는 줄에 걸치면 그 줄들은 원문으로 보인다(story.md 범위 2를 따름. design.md의 '제목 줄에 선택 바탕'은 버림). ⌥⌘F는 문서를 0.2초 안에 끝까지 읽지 못하는 아주 긴 노트에서는 아무 일도 하지 않는다.
- 리뷰 요청 3회 한도를 다 썼고, 마지막 지적 R5(앞부분만 읽은 구문 트리로 이름을 세던 것)는 재리뷰 없이 executor 검증으로 고쳤다. QA 미확인: 완료 조건 2의 실제 클립보드 붙여넣기 되돌리기, 14의 코드 줄 끝에서 누르는 단축키. 완료 조건 15(실제 앱 한글 입력 중 ⌥⌘F)는 사람 확인 항목이다.

## 바뀐 파일
- 새 파일: `src/editor/fold.ts`, `src/editor/footnote.ts`
- 고친 파일: `src/editor/{livePreview,table,image,slash}.ts`, `src/editor/Editor.tsx`, `src/components/{blockIcons.ts,NameTip.tsx}`, `src/styles/{editor,tokens,tree}.css`

<!-- c2h:stats {"rounds":3,"max":3,"qa":false,"basis":"verified_fixes","checks":["reviewer"],"at":"2026-12-08T13:20:48.120Z","team":{"planner":{"agent":"claude","model":"claude-fable-5-2","effort":"medium"},"executor":{"agent":"claude","model":"claude-opus-5-5","effort":"high"},"reviewer":{"agent":"pi","model":"openai/gpt-6.2-sol","effort":"medium"},"designer":{"agent":"claude","model":"claude-fable-5-2","effort":"medium"},"qa":{"agent":"pi","model":"openai/gpt-6.1-terra","effort":"medium"}}} -->

<!-- c2h:sealed 20261208T132048119000Z-643091879ecd -->
