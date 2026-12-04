/** 노트 폴더가 정해졌는지: 첫 실행 안내(`onboarding`), GitHub에 연결됨(`github`), 이 Mac에만(`local`). */
export type ConnectionMode = "onboarding" | "github" | "local";

/** 로그인을 시작해 받은 기기 코드. `attempt`는 이 로그인의 차례 번호(기다리기·준비에 넘긴다). */
export interface LoginCode {
  attempt: number;
  /** 사용자가 GitHub 페이지에 넣는 코드(`WDJB-MJHT` 모양). */
  userCode: string;
  /** 기다리기 요청 사이의 최소 간격(초). */
  interval: number;
  expiresIn: number;
}

/** 기다리기 한 번의 결과. `stale`은 그사이 취소되거나 새 로그인이 시작된 것이라 버린다. Rust `commands::Poll`과 같다. */
export type Poll =
  | { kind: "pending" }
  | { kind: "slowDown"; interval: number | null }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "approved" }
  | { kind: "failed" }
  | { kind: "stale" };

/** 저장소 준비 실패. `public`: 계정에 공개 저장소가 이미 있다. */
export class PrepareError extends Error {
  constructor(readonly kind: "public" | "other") {
    super(kind);
  }
}

/** 첫 실행 안내와 연결. 실제 앱은 Rust 명령, 브라우저 모드는 가짜 GitHub. */
export interface Connection {
  status(): Promise<ConnectionMode>;
  /** `다음에`로 끝낸다: 이 Mac의 로컬 노트 폴더를 쓴다. */
  useLocal(): Promise<void>;
  /** 로그인을 시작한다(코드를 받고 브라우저에서 GitHub 페이지를 연다). 받지 못하면 던진다. */
  startLogin(): Promise<LoginCode>;
  /** `GitHub 열기`: 코드 입력 페이지를 다시 연다. */
  openLoginPage(): Promise<void>;
  poll(attempt: number): Promise<Poll>;
  /** 기다리기를 멈추고 받은 로그인 정보를 버린다. */
  cancelLogin(): Promise<void>;
  /** 승인된 로그인으로 노트 저장소를 준비한다. 실패하면 `PrepareError`. */
  prepare(attempt: number): Promise<void>;
  /** `시작하기`: 창을 노트 창으로 키운다. */
  startNotes(): Promise<void>;
  /** 연결을 해제하고 창을 안내 창으로 되돌린다. */
  disconnect(): Promise<void>;
  /** 앱 메뉴의 `연결 해제…`를 눌렀다. 그만 들으려면 돌려준 함수를 부른다. */
  onDisconnectRequested(handler: () => void): () => void;
  /** 앱 메뉴의 `설정…`(⌘,)을 눌렀다. 그만 들으려면 돌려준 함수를 부른다. */
  onSettingsRequested(handler: () => void): () => void;
}
