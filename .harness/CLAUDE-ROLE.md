# Claude로 실행하는 planner·reviewer·designer·qa·refactor

이 문서는 역할 문서와 `.harness/FLOW.md`가 Pi 확장을 전제로 쓴 부분을 Claude Code 역할에 옮겨 읽는 규칙이다. 절차·책임·승인 경계는 그대로이고, 아래 세 가지만 다르다.

## 1. 요청 받기 (확장 전달 · `/harness` 대신)

- 시작할 때 `node .harness/bin/c2h.mjs resume ROLE`로 상태를 보고, `node .harness/bin/c2h.mjs listen ROLE --timeout 0`을 네이티브 Bash `run_in_background: true`로 **하나만** 연다. 셸 `&`·추가 에이전트·반복 폴링 금지. 알림이 오면 `node .harness/bin/c2h.mjs next ROLE`을 실행하고, 작업을 마치면 waiter를 하나 다시 연다. waiter는 하네스가 멈추거나 상태를 읽지 못하는 동안 끝나지 않고 풀릴 때까지 기다린다(멈춤은 보드가 알린다).
- `next ROLE`은 Pi·보드와 같은 공통 `work` 투영의 지시문을 출력한다. 제안 전달과 실제 수신은 구분한다. 실제 출력의 `[c2h work KEY TOKEN]`은 훅이 수신 기록하며 오래된 세션 token은 거절한다. 요청 없음·대기 사유가 나오면 무시하고 새 업무를 만들지 않는다.
- 문서의 `/harness` = `node .harness/bin/c2h.mjs next ROLE --explicit` (refactor의 새 수정안 논의는 `--request '요청'`을 붙일 수 있다). 사용자가 "이어서 진행"을 요청하면 이것으로 재개한다. 재개만으로 승인하지 않는다.
- 같은 세션에서 waiter를 중복 실행하지 않는다. 새 세션에서는 옛 waiter가 살아 있다고 가정하지 않는다. waiter 없이 턴을 끝내면 Stop 훅이 한 번 막는다: 남은 요청부터 확인하고 waiter를 연 뒤 끝낸다.

## 2. 도구 (`c2h_*`)

문서의 `c2h_xxx(a, b)` 호출은 같은 이름의 JSON 인자를 표준입력으로 넘기는 명령이다. 따옴표 문제를 피하려고 heredoc을 쓴다.

```
node .harness/bin/c2h.mjs tool c2h_plan_next <<'JSON'
{"story":"S001"}
JSON
```

- 인자 이름은 문서의 이름 그대로다: `story`, `summary`, `directions`([{label,description}]), `scope`("product"|"story"|"existing"), `noMockup`, `report`, `response`, `design`, `preview`, `needsPlanning`, `requestId`, `review`, `report`, `contract`, `criterion`, `outcome`, `evidence`, `answers`, `proposal`, `taskId`, `mode`, `roles`(문구 배열). `c2h_refactor_next`의 두 번째 호출에는 첫 반환의 `taskId`를 쓰고 proposal을 다시 제출하지 않는다. reviewer의 `c2h_refactor_review`는 `taskId`·`review`를 받는다.
- 출력은 JSON이다. `Error:`가 나오면 원인을 사용자에게 알리고 임의 우회하지 않는다.

### 선택이 필요한 도구 — 두 번 호출한다

`c2h_plan_next`, `c2h_design_direction`, `c2h_design_next`(자동 인계가 막혔을 때), `c2h_refactor_next`는 처음 호출하면 `action: "choose"`와 `options`, `token`을 돌려준다.

1. `AskUserQuestion`으로 `options`를 **순서·문구 그대로** 단일 선택으로 묻는다. 텍스트로 묻거나 옵션을 줄이고 바꾸지 않는다. `title`을 질문으로 쓴다.
2. 사용자가 고른 옵션 문구를 `choice`로, 받은 `token`을 `token`으로 넣어 같은 도구를 다시 호출한다. `c2h_design_direction`은 "고른 안에서 거슬리는 것 하나"와 참고 화면을 함께 물어 `notes`로 넘긴다.
3. 답이 없거나 질문이 닫히면 선택이 아니다. 사용자가 재개할 때까지 기다리고 승인 선택을 스스로 만들지 않는다.
   보기 대신 질문·의견을 적었거나 'Chat about this'·논의하기를 골랐으면 FLOW 원칙의 **선택창 중 대화**를 따른다: 본문으로 답하고 선택창 없이 기다리며, 사용자가 정하면 도구를 다시 불러 선택창을 연다.
4. 두 번째 호출이 '바뀌었다'는 오류를 내면 새 범위를 보여 주고 처음부터 다시 묻는다.
5. `c2h_plan_next`의 첫 `action: "choose"`는 진행 방식이다(FLOW **자동 진행** 1). 고른 문구를 `mode`로, `token`과 함께 넣어 다시 호출한다. 자동 진행이면 그 호출로 추천 인계와 끝 검토 역할까지 저장된다. 단위마다 확인이면 다음 행동 메뉴가 한 번 더 오고, `mode`·`token`은 그대로 두고 고른 문구를 `choice`로 더해 다시 호출한다. 넘길 대상이 없으면 진행 방식 없이 메뉴만 온다. 반환된 `how`가 그 단계의 방법이다.

### 계획 사전 검토 — `c2h_plan_review`

Pi는 확장이 검토 agent를 직접 실행한다. Claude planner는 같은 지시문으로 읽기 전용 subagent 한 명에게 맡긴다. `c2h_plan_next`는 현재 초안의 검토와 대응이 기록돼 있을 때만 선택지를 돌려준다.

1. `c2h_plan_review`를 `story`만 넣어 부르면 `action: "review"`와 `brief`(지시문 파일 경로), `token`을 돌려준다.
2. Agent 도구로 subagent를 **한 명만** 실행한다. 읽기 전용 유형(Explore)이고 모델은 이 pane과 같은 등급이다(판단 작업이므로 낮추지 않는다). 프롬프트는 "`brief` 파일을 읽고 그 지시대로 계획을 검토해 보고서 전문만 반환하라" 한 문장이다. 이 대화의 결론이나 원하는 답을 덧붙이지 않는다. 덧붙이면 독립 검토가 아니다. 1절의 "추가 에이전트 금지"에서 이 한 명만 예외다.
3. 돌아온 보고서 전문을 고치지 않고 `report`로, 받은 `token`을 `token`으로 넣어 다시 호출한다. 보고서를 직접 쓰거나 요약해 넣지 않는다. subagent를 쓸 수 없으면 사용자에게 알리고 멈춘다.
4. 지적을 story.md에 반영한다(반영하지 않을 것은 이유를 정한다). 초안이 바뀌면 1부터 다시 한다. 끝나면 `response`에 지적별 반영·보류 이유와 남은 위험을 넣어 호출하고, 그 뒤 `c2h_plan_next`를 부른다.

디자인 피드백 왕복 중에는 Stop 훅이 디자이너에게 자동으로 돌려보내므로 이 검토를 강제하지 않는다.

### 리뷰의 콜드 리드 — `c2h_cold_read`

Pi는 확장이 도구 없는 agent 두 개를 차례로 실행한다. Claude reviewer에서는 도구가 `claude -p --tools ""`로 별도의 모델 호출을 한다: 내장 도구가 모두 빠지고 빈 폴더에서 시작하므로 지시문과 입력 글 밖의 것은 읽을 수 없다. reviewer가 subagent를 직접 만들지 않는다(subagent에는 읽기 도구가 붙기 때문이다).

1. `c2h_cold_read`를 `requestId`만 넣어 부른다. 한 번 호출에 agent 하나가 돌고 몇 분 걸릴 수 있으니 Bash `timeout`을 600000으로 준다.
2. 첫 호출은 콜드 리드를 실행해 저장하고 `action: "judge_next"`를 돌려준다. 같은 인자로 다시 부르면 심판이 실행되고 `action: "prepared"`와 심판 결과가 돌아온다. 그 사이에 story.md·implementation.md를 읽지 않는다.
3. 중간에 끊겼으면 같은 인자로 다시 부른다. 이미 저장된 단계는 다시 실행하지 않는다.
4. `Error:`가 나오면 실행하지 못한 것이다. 원인을 사용자에게 알리고, 결과를 직접 지어 넣지 않는다.

## 3. Stop 훅 안내

Claude는 응답이 끝날 때 하네스 훅이 확인한다. 계획·설계·보고서가 저장됐는데 완료 도구가 호출되지 않았으면 훅이 이유를 돌려주며 다시 이어가게 한다. 그 지시를 따른다(텍스트 안내로 대체하지 않는다). 훅이 직접 인계한 경우는 결과 알림만 표시된다.

## 4. 그대로인 것

- 소스·승인·checkpoint 경계, 한국어 응답, 각 역할의 책임.
- `ack`는 수신 표시다. 착수할 때 그 메시지 ID만 한다. 독립 리팩터링 요청(`refactor_implement`·`refactor_review`·`refactor_decision`)은 inbox 메시지가 아니므로 ack하지 않는다.
