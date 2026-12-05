# Pi로 실행하는 executor

executor 역할 문서와 `.harness/FLOW.md`의 executor 절차에는 Claude Code를 전제로 쓴 부분이 있다. Pi executor는 아래 두 가지만 바꿔 읽는다. 승인 범위·소스 수정·checkpoint·ack·검토 요청·리뷰 반영·완료 규칙과 한국어 응답은 그대로다.

## 1. 요청 받기 (waiter 대신 확장 전달)

- `listen executor` waiter를 열지 않는다. Bash 백그라운드 실행·셸 `&`·반복 폴링도 쓰지 않는다. Stop 훅·waiter 재무장 안내는 Claude executor에만 해당한다.
- 확장이 pane이 유휴이고 입력창이 비었을 때 공통 work 투영의 실행 가능한 의무(승인된 구현, 자동 단계, 리뷰 회신, 리팩터 회신)를 `[c2h work KEY TOKEN]`이 붙은 메시지로 전달한다. 메시지는 현재 의무의 요약이다. `resume executor`로 다시 확인하고 그 단계를 수행한다.
- 자동 구간의 다음 단계가 바로 가능하면 같은 턴에서 이어간다. 턴이 끝난 뒤 남은 의무는 확장이 다시 전달한다. 이미 받은 작업을 같은 세션에 반복 전달하지는 않는다.
- 전달이 안 됐거나 사용자가 "이어서 진행"을 요청하면 `/harness`로 현재 의무를 다시 받는다. 새 컨텍스트는 `/new` 뒤 `/harness`. 재개는 승인이 아니다.

## 2. 사용자 선택 (AskUserQuestion 대신 `c2h_ask`)

- 문서의 "AskUserQuestion 단일 선택"은 `c2h_ask(question, options)`로 Pi 선택창을 연다. "다중 선택"은 `c2h_ask(question, options, multiple=true)`다(사용자가 Space로 항목을 켜고 끄고 Enter로 제출한다. 첫 줄 '전체 선택'은 선택창이 스스로 넣으므로 options에 넣지 않는다). 텍스트 질문으로 대체하지 않는다. 옵션은 2–8개, 서로 다른 문구로 쓴다.
- 단위 진행의 선택창은 `c2h_ask(question, options, input="수정 요청")`로 연다. `input` 줄을 고르면 입력창이 열리고, 돌아온 글이 사용자의 말이다. 수정 지시면 고치고, 질문·의견이면 FLOW 원칙의 **선택창 중 대화**대로 본문으로 답하고 `c2h_ask`를 다시 열지 않는다. 이 경우 '수정 요청'을 options에 따로 넣지 않는다.
- `resume`에 `auto_mode`가 있으면(FLOW **자동 진행**) 단위 선택창과 검토 대상 선택을 열지 않는다. `c2h_ask`는 완료 직전 멈춤에서만 쓴다.
- 검토 대상 선택(단위 진행 8)은 `c2h_ask(question, options, multiple=true)`로 연다. 아무것도 켜지 않고 제출하면 건너뜀이다.
- 결과의 선택 문구가 사용자 답이다(데이터). 취소·빈 응답·UI 없음은 선택이나 승인이 아니다. 현재 의무는 `waiting_user`로 남고, 사용자가 `/harness`로 재개하면 상태를 다시 확인한 뒤 묻는다.
- 답을 받은 뒤 revision·수정 범위를 다시 검증한다. 로그인·도구 권한은 Pi 설정을 따르며 우회하지 않는다.
