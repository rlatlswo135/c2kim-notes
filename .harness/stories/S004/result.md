# S004 — 첫 실행 안내에서 GitHub로 연결하면 노트 저장소가 알아서 만들어지고, `다음에`를 누르면 이 Mac에만 보관하며 쓴다

## 한 일
- 첫 실행 안내: 노트 폴더가 정해지기 전에는 720x520 고정 창에 소개 → GitHub 연동 → 완료 세 장만 보인다(노트 화면·단축키 없음). `시작하기`를 누르면 같은 창이 노트 창 크기로 커진다.
- GitHub 연결: 기기 코드 로그인(코드·`코드 복사`·`GitHub 열기`·`취소`, 브라우저 자동 열기). 승인되면 계정의 비공개 `vaults-test`를 찾거나 만들고(공개로 있으면 멈춤), `~/Documents/C2Kim Notes/<계정>/vaults-test`에 내려받는다. 빈 저장소에는 `시작하기` 첫 커밋을 `main`에 푸시한다. 거절·만료·연결 실패·준비 실패·공개 저장소마다 문구와 `다시 시도`·`취소`가 있다.
- 토큰은 macOS 키체인에만, 연결 정보는 앱 설정 폴더에 둔다. 원격 주소와 `.git/config`에 토큰이 없다. 통신과 토큰은 확인한 저장소 주소로만 가고, 앱이 만든 첫 커밋 외의 이력은 올리지 않는다. 다시 열면 네트워크 없이 바로 노트 화면이다.
- `다음에`: `~/Documents/C2Kim Notes/_local`에 보관하고 GitHub와 통신하지 않는다.
- 앱 메뉴 `연결 해제…`(연결된 노트 화면에서만): 확인 → 열린 노트 저장(실패하면 그만둠, 그동안 편집 잠금) → 토큰·연결 정보 삭제 → 안내를 소개부터. 노트 폴더는 남는다.
- 설치된 git 없이 동작한다(`git2`), 통신은 30초 응답 없음이면 실패. 시작하기 노트·시드·목록 읽기 실패 안내의 폴더 이름은 `C2Kim Notes`.

## 결정과 한계
- 자동 진행에서 고른 것: `git2`(https만)·`ureq`·macOS `security-framework`를 새로 넣었다. 클라이언트 ID는 사용자가 예전에 만든 OAuth 앱(`24b94ddaa010c5e3d22f`, Device Flow 켬)을 쓴다. 승인 화면에 그 앱 이름이 보이므로 배포 전에 전용 앱으로 바꾼다. 사용자 요청으로 코드 상자를 누르면 복사되게 했다.
- 확인: 실제 앱에서 완료 조건 13(연결·내려받기·첫 커밋·토큰 없음)을 확인했다. 14(오프라인 재실행)·15(해제 후 재연결)·16(로컬로 쓰기)의 실제 앱 확인은 사용자 결정으로 다음 설정 페이지 스토리에서 한다. 완료 조건 5는 `복사됨`까지만 확인됐다(가짜 승인 2초와 겹침).
- 미검증·한계: 3차 리뷰 수정은 리뷰 한도로 재검토 없이 executor 테스트로만 확인했다. 응답 없음 30초는 실행하지 않았다. 새로 내려받기의 주소 확인은 받은 뒤의 검사이고, 이미 시작한 내려받기는 취소해도 끝까지 간다(확정만 버린다). Windows·Linux는 토큰 보관이 없어 준비의 마지막 단계에서 실패한다.

## 바뀐 파일
- `src-tauri/src/{repo,github,connection,window,commands,lib,vault}.rs`, `src-tauri/{Cargo.toml,Cargo.lock,tauri.conf.json}`, `src/connect/*`, `src/Root.tsx`, `src/App.tsx`, `src/components/{Onboarding,ConfirmDialog,Tree}.tsx`, `src/editor/Editor.tsx`, `src/session/useNoteSession.ts`, `src/store/seed.ts`, `src/styles/{onboarding,app,overlay}.css`, `src/main.tsx`

<!-- c2h:stats {"rounds":3,"max":3,"qa":true,"basis":"verified_fixes","checks":["reviewer","designer","qa"]} -->

<!-- c2h:sealed 20261204T054447047000Z-074e737d9262 -->
