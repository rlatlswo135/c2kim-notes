# S012 구현 기록

단위 1 확인 중에 사용자가 자동 진행으로 바꿨다(`c2h auto S012 --roles reviewer,designer,qa`). 단위 1은 사용자가 목록을 확인했고, 단위 2부터는 묻지 않고 이 표로 진행한다. 끝 검토 역할: reviewer · designer · qa.

## 단위

| 번호 | 볼 결정 | 제안 | 버린 대안과 이유 | 상태 | 커밋 |
| --- | --- | --- | --- | --- | --- |
| 1 | 수식을 알아보는 곳 | 새 파일 `src/editor/math.ts`의 상태 필드가 글자의 모양으로 글 안 수식(`$…$`)과 수식 블록(`$$`…`$$`)을 모은다. 코드·표 줄은 건너뛰고, 블록은 여는 줄의 자리(문서 바로 아래·펴진 접는 글)만으로 가리며, 커서가 놓인 빈 줄은 블록을 끊지 않는다 | 파서 확장(`@lezer/markdown`의 인라인·블록 파서): 블록 규칙이 커서 자리(빈 줄)에 달려 파서가 알 수 없고, 글 안 수식만 파서로 하면 알아보는 곳이 둘로 갈린다. 꾸밈(livePreview) 안에서 계산하기: 키·클릭·찾기도 같은 범위를 읽어야 해서 떼어 둔다(S011 각주·접는 글과 같다) | 승인 | 6e87636 |
| 2 | 수식의 읽을 때 모습 | `katex`를 넣고, 글 안 수식은 줄 안 위젯, 수식 블록은 원문 줄 전체를 대신하는 블록 위젯(`cm-math-block`)으로 그린다. 오류는 원문 고정폭 + 점선 밑줄 / `cm-img-state` 모양의 안내다. 수식 범위에 걸친 다른 꾸밈은 만든 뒤 한 번에 버린다(접는 글의 `covered`와 같은 방식) | 구문 트리를 돌 때 꾸밈마다 수식 범위를 검사하기: 꾸밈 종류마다 넣어야 해서 빠뜨리기 쉽다 | 승인(자동) | c022758 |
| 3 | 고치는 동안의 수식과 '마지막으로 그려진 그림'을 두는 곳 | 커서가 블록 안이면 원문 줄(고정폭, `$$`는 기호 색)과 닫는 줄 아래의 블록 위젯. 블록마다 마지막으로 그려진 수식은 편집기 플러그인(`MathMemory`)이 여는 줄 자리(변경에 따라 옮김)로 기억하고, 커서가 블록을 떠나면 잊는다 | 위젯의 `updateDOM`으로 앞 DOM 이어 쓰기: CodeMirror가 자리로 DOM을 고르므로 다른 블록의 그림이 남을 수 있다(story.md 경고). 상태 필드에 두기: 그린 결과를 상태에 넣으려면 거래를 따로 보내야 한다 | 승인(자동) | 48afc57 |
| 4 | 다이어그램을 그리는 곳 | 새 파일 `src/editor/diagram.ts`의 편집기 플러그인(`DiagramRenderer`)이 `mermaid`를 처음 그릴 때 `import()`로 읽고, 블록마다(여는 줄 자리) 결과를 모은다. 처음은 바로, 그린 적이 있으면 0.3초 멈춘 뒤 그린다(`securityLevel: 'strict'`). 위젯은 결과를 듣고(그림 줄의 `ImageLoader`와 같은 방식) 새 그림이 올 때까지 앞 그림을 둔다. livePreview의 코드 블록이 언어 `mermaid`면 읽을 때는 원문을 가리고 그림만, 고칠 때는 코드 블록 + 닫는 줄 아래 그림 | 위젯마다 따로 그리기: 다시 그리는 동안 앞 그림을 잇거나 테마 바뀜에 모두 다시 그리려면 결과를 한곳에 모아야 한다. 정적 `import`: 앱 시작에 읽힌다(범위 15) | 승인(자동) | 5882ae9 |
| 5 | 테마가 바뀌면 다시 그리기 | Editor의 `layoutKey`가 실제로 바뀌면 효과(`themeChanged`) 하나를 보내고, 다이어그램 플러그인이 0.3초 멈춘 뒤 `--diagram-*` 변수의 계산된 색(`settings/colors.ts`의 `colorHex`)으로 모든 그림을 다시 그린다. 그동안 앞 그림은 그대로다 | 테마 값을 위젯의 비교(`eq`)에 넣기: 위젯이 새로 만들어져 모든 꾸밈을 다시 만들고 앞 그림을 잇는 길이 하나 더 생긴다. `.app`의 속성 바뀜을 지켜보기: `layoutKey`가 이미 같은 신호다 | 승인(자동) | 1c6bb66 |
| 6 | 그림 블록에 들어가기 | 그림·오류 안내·그리는 중 표시를 누르면 첫 내용 줄의 끝(한 줄 수식은 닫는 `$$` 앞), 위아래 줄의 ↑·↓는 가려진 여는 줄·닫는 줄에 놓는다(표·그림 줄의 키와 같은 방식, 그림 줄 키 다음·기본 키 앞). 찾기의 지금 일치가 가려진 원문 안이면 원문으로 연다 | 대안 없음(기존 패턴) | 승인(자동) | e0b6ed5 |
| 7 | 슬래시 메뉴의 `수식`·`다이어그램` | `SLASH_ITEMS`의 `접는 글` 아래에 둘, 아이콘 `math`·`diagram`은 `blockIcons.ts`(design.md의 모양) | 대안 없음(기존 패턴) | 승인(자동) | a76bc57 |

## 구현 판단

- 글 안 수식의 짝: 여는 `$` 다음으로 닫을 수 있는 첫 `$`에서 닫는다(앞의 후보가 닫는 규칙에 걸리면 다음 후보를 본다). 그래서 `$a$1 … $b$.`처럼 숫자 앞의 `$`를 지나 뒤의 `$`에서 닫히는 수식도 생긴다: story.md 범위 1의 규칙을 글자 그대로 적용한 결과다(GitHub의 실제 결과는 미확인).
- 빈 줄 아래의 `$$` 줄은 위의 닫히지 않은 `$$`와 상관없이 새 블록을 연다(범위 2의 '여는 줄' 규칙).
- 수식을 통째로 품는 글자 꾸밈(`**a $x$ b**`의 굵게)은 버리지 않고 수식 앞뒤로 잘라 남긴다. 범위 3은 '경계에 걸친 꾸밈'만 통째로 버리라고 했고, 수식 안의 글자만 꾸밈을 받지 않으면 된다.
- KaTeX는 `trust: false`(`src/editor/math.ts` `renderTex`), `strict: "ignore"`로 그린다. 뒤의 것은 수식 안의 한글 같은 유니코드 글자마다 콘솔 경고를 내지 않게 한 것이다(그리기 결과는 같다).
- 고치는 동안의 오류 한 줄의 클래스는 수식·다이어그램이 함께 쓰므로 `cm-fig-note`로 했다(design.md는 `cm-math-*`·`cm-diagram-*`를 권했다). 고칠 때의 수식 원문 줄에 `cm-math-src`를 더했다(design.md의 '새 클래스 넷'에 없던 하나).
- 수식 블록의 가로 스크롤은 새 감싸개 없이 KaTeX의 `.katex-display`에 둔다(바깥 여백 0, 안쪽 위아래 8px, `overflow: auto hidden`). 넘칠 때 왼쪽 끝에서 시작하는 것은 글줄 정렬(가운데)이 넘치면 앞에서 시작하는 브라우저 동작에 기댄다(브라우저 미확인).
- 다이어그램의 '앞 그림을 잊는다'는 커서가 밖인 위젯이 오류를 보일 때 한다(`DiagramWidget.show`). 수식은 플러그인이 선택이 바뀔 때 잊는다(`MathMemory.update`).
- Mermaid의 색: design.md 대응표의 변수에 더해, 바탕의 밝기로 `darkMode`를 켠다(`theme: "base"`가 파생 색을 어둡게/밝게 고르는 데 쓴다). 시퀀스 다이어그램의 배우·메모 색은 Mermaid가 이 값에서 파생한다(브라우저 미확인).
- 테마 신호는 노트를 열 때는 보내지 않는다(처음 그리는 색이 곧 지금 색이라 두 번 그리게 된다).
- '검증하지 않는 것'의 '코드로 확인' 갈래:
  - 닫는 `$` 뒤 숫자·`\$`·빈 수식·글 줄 안의 `$$x$$`: `math.ts` `inlineSpans`(임시 확인).
  - 글자가 없는 `$$` 블록, 커서가 없는 빈 줄이 낀 `$$`, 코드 블록 안의 `$$`가 닫는 줄이 되지 않는 것, 사이의 줄이 `- `로 시작하는 블록, 한 줄짜리 블록, 목록·인용 안: `math.ts` `readMath`(임시 확인).
  - 내용 줄이 표·그림 줄 모양인 수식 블록, 수식 안의 `*`·`_`, 경계에 걸친 기울임: `livePreview.ts` `clearMath`(임시 확인).
  - 한 줄짜리 블록의 커서 자리와 ↑·↓: `math.ts` `mathEntry`(임시 확인)·`drawnBlockAt` + `figure.ts` `enterHidden`(키 이동은 화면 배치가 있어야 해 미확인).
  - 닫는 줄이 없는 `mermaid` 블록, 목록·인용 안의 다이어그램: `diagram.ts` `diagramBlock`(임시 확인).
  - 검색 결과·목차로 가려진 원문에 들어가기: 커서를 놓는 길이라 `math.ts` `blockEditing`·livePreview의 `fencedCode`가 원문으로 연다(찾기와 같은 길).
  - 넓은 수식의 가로 스크롤과 넓은 그림의 줄어듦: `editor.css`의 `.cm-math-block .katex-display`(`overflow: auto hidden`)와 `.cm-diagram-block > svg`(Mermaid가 넣는 `width="100%"`·`max-width`를 그대로 둔다).

## 변경 파일

- `src/editor/math.ts`(새 파일): 수식 알아보기(`mathField`), KaTeX 그리기(`renderTex`), 글 안·블록 위젯, 고치는 동안의 기억(`MathMemory`), 누르기 자리·↑·↓(`mathKeys`)
- `src/editor/diagram.ts`(새 파일): 다이어그램 알아보기(`diagramBlock`), Mermaid 읽기·그리기·색(`draw`, `mermaidConfig`), 블록마다 그림 모으기·테마 다시 그리기(`DiagramRenderer`, `themeChanged`), 위젯, 누르기 자리·↑·↓(`diagramKeys`)
- `src/editor/figure.ts`(새 파일): 상태 줄, 고치는 동안의 오류 한 줄, 누르기(`enterOnPress`)·↑·↓(`enterHidden`)
- `src/editor/livePreview.ts`: 수식 꾸밈과 수식 안 꾸밈 버리기(`clearMath`), 다이어그램 코드 블록, 찾기의 지금 일치로 원문 열기
- `src/editor/Editor.tsx`: 확장 연결, `layoutKey`가 바뀌면 `themeChanged`
- `src/editor/slash.ts`, `src/components/blockIcons.ts`: 메뉴 `수식`·`다이어그램`, 아이콘 `math`·`diagram`
- `src/styles/editor.css`, `src/styles/tokens.css`: 수식·다이어그램 CSS, 변수 여섯(`--math-error-line`, `--diagram-*`)
- `package.json`, `pnpm-lock.yaml`: `katex` ^0.19.1, `mermaid` ^12.4.1

## 완료 조건별 결과

자동 검사: `pnpm typecheck` 통과 · `pnpm build` 통과(단위마다). 화면 자동 테스트 도구가 없어 아래 '임시 확인'은 스크래치 스크립트(rolldown으로 묶어 node로 실행, 커밋하지 않음)로 상태·꾸밈·위젯·명령을 확인한 것이다. 위젯의 DOM은 아주 작은 가짜 DOM으로, Mermaid는 가짜 모듈로 대신했다. 실제 화면의 클릭·키·그림 모양·Mermaid 그리기는 확인하지 않았다(브라우저는 QA).

| 완료 조건 | 실제 결과 |
| --- | --- |
| 1 | 임시 확인: 글 A에서 글 안 수식 둘, 블록 그림 하나, 돈 줄은 원문. 그림 모양은 브라우저 미확인 |
| 2 | 임시 확인: 첫 줄 커서면 `$` 넷만 기호 색, `a*b*c`에 기울임 없음 |
| 3 | 임시 확인: 그림 누르기 → 둘째 줄 끝, 원문 줄 셋 + 닫는 줄 아래 그림, 오류면 마지막 수식 + 이유 한 줄. 1초 안의 갱신은 브라우저 미확인 |
| 4 | 코드: `mathKeys`(`enterHidden`). 실제 키 이동은 브라우저 미확인 |
| 5 | 임시 확인: 글 B 밖은 원문 대신 그림 하나. 그림 모양·클릭 자리는 브라우저 미확인 |
| 6 | 임시 확인: 그림 누르기 → `flowchart LR` 줄 끝, 안이면 코드블록 + 아래 그림, 다시 그리는 동안 앞 그림(가짜 Mermaid로 0.3초 멈춘 뒤 마지막 원문만 그림). 실제 그림 바뀜은 브라우저 미확인 |
| 7 | 임시 확인: 수식 블록 오류 안내, 다이어그램 오류 안내(가짜 Mermaid의 오류 첫 줄), 글 안 오류는 `cm-math-error`. 다이어그램 오류에서 고쳐 그리기는 브라우저 미확인 |
| 8 | 임시 확인: 글 D의 인라인 코드·코드 블록 안은 수식 아님 |
| 9 | 임시 확인: 메뉴 순서, `/수식` 결과·커서, 넣자마자 블록. 치는 동안의 그림은 브라우저 미확인 |
| 10 | 임시 확인: `/다이어` 네 줄·커서 셋째 줄 끝·빈 줄 하나, 넣자마자 아래 그림(위젯). 실제 그림은 브라우저 미확인 |
| 11 | 임시 확인(가짜 Mermaid): 테마 신호 → 0.3초 멈춘 뒤 새 색으로 한 번 다시 그림, 그동안 앞 그림. 실제 색은 브라우저 미확인 |
| 12 | 임시 확인: 찾기 일치가 다이어그램 안이면 원문 코드 + 아래 그림 |
| 13 | 임시 확인: 접힌 접는 글 안은 그림·간격 없음, 펴진 접는 글 안은 `cm-fold-body` |
| 14 | 미실행(사람 확인 필수) |

빌드 결과(`du -sk dist`): 시작 1,592KB → katex 뒤 3,048KB(KaTeX 글꼴 woff2·woff·ttf) → mermaid 뒤 8,500KB. 첫 묶음 `index-*.js` 909KB → 1,177KB.
Mermaid를 다이어그램이 없는 노트에서 읽지 않는 근거: Mermaid는 `dist/assets/mermaid.core-*.js`(670KB)와 `mermaid-parser.core-*.js` 등으로 나뉘고, `dist/index.html`에는 첫 묶음 `<script>`와 CSS뿐이며 `modulepreload`가 없다. 첫 묶음 안에서 `mermaid.core`는 `diagram.ts` `draw`의 `import()` 안에서만 나온다(정적 `import` 없음).
외부 주소: 빌드 결과의 JS·CSS·HTML에 외부 주소의 `url(…)`·`<script src>`·`<link href>`·`import()`가 없다. 묶음 안의 `http(s)://`는 SVG 이름공간(w3.org)과 오류 문구 속 문서 주소뿐이다.
보안 설정: KaTeX `trust: false` — `src/editor/math.ts` `renderTex`. Mermaid `securityLevel: "strict"` — `src/editor/diagram.ts` `mermaidConfig`.
테마 색을 Mermaid가 읽는 형식으로 바꾸는 곳: `src/editor/diagram.ts` `mermaidConfig`(`settings/colors.ts` `colorHex`로 `#rrggbb`). 테마가 바뀔 때 다시 그리는 경로: `src/editor/Editor.tsx`의 `layoutKey` 효과 → `themeChanged` → `DiagramRenderer.redrawAll`. 다시 그리는 동안 앞 그림을 잇는 곳: `DiagramRenderer`의 블록별 `Slot`(`result`·`svg`)과 `DiagramWidget.show`, 수식은 `MathMemory`와 `MathBlockWidget.toDOM`.

## 미실행

- 브라우저 확인(완료 조건 1~13의 화면·클릭·키·실제 KaTeX·Mermaid 그림): executor는 브라우저를 띄우지 않는다. 끝 검토의 QA가 본다.
- 완료 조건 14(실제 앱·WebKit·네트워크 끊기): 사람 확인 필수.

## 미충족

- 없음(화면 확인은 QA 결과를 기다린다).

## 리뷰와 반영
