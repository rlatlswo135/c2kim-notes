/** 노트 폴더가 정해졌는지: 첫 실행 안내(`onboarding`), GitHub에 연결됨(`github`), 연결 없이 이 Mac에만(`local`). */
export type ConnectionMode = "onboarding" | "github" | "local";

/** 설정 창의 `GitHub` 묶음에 보이는 연결 상태. `login`이 없으면 연결되지 않음. `folder`는 `문서/C2Kim Notes/…` 모양이다. */
export interface ConnectionInfo {
  login: string | null;
  folder: string;
}

/** 로그인을 시작해 받은 기기 코드. `attempt`는 이 로그인의 차례 번호(기다리기·준비·연결에 넘긴다). */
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

/**
 * 준비한 저장소와 지금 노트 폴더. Rust `commands::PreparedRepo`와 같다.
 * `same`: 지금 노트 폴더가 바로 그 저장소 폴더(같은 계정으로 다시 연결). `localNotes`: 지금 노트 폴더에서 쓰던 노트 수,
 * `repoNotes`: 저장소의 노트 수. 둘 다 처음 그대로의 `시작하기`는 세지 않는다.
 */
export interface PreparedRepo {
  same: boolean;
  localNotes: number;
  repoNotes: number;
}

/** 저장소 준비 실패. `public`: 계정에 공개 저장소가 이미 있다. */
export class PrepareError extends Error {
  constructor(readonly kind: "public" | "other") {
    super(kind);
  }
}

/** 연결(합치기) 실패. `undo`: 합친 것을 되돌리지도 못했다(준비한 저장소를 버렸다: 다시 시도하지 않고 취소 뒤 처음부터). */
export class ConnectError extends Error {
  constructor(readonly kind: "undo" | "other") {
    super(kind);
  }
}

/** 첫 실행 안내와 설정 창의 연결. 실제 앱은 Rust 명령, 브라우저 모드는 가짜 GitHub. */
export interface Connection {
  status(): Promise<ConnectionMode>;
  /** 지금 연결 상태와 노트 폴더(노트 화면에서만). */
  info(): Promise<ConnectionInfo>;
  /** `다음에`로 끝낸다: 이 Mac의 로컬 노트 폴더를 쓴다. */
  useLocal(): Promise<void>;
  /** 로그인을 시작한다(코드를 받고 브라우저에서 GitHub 페이지를 연다). 받지 못하면 던진다. */
  startLogin(): Promise<LoginCode>;
  /** `GitHub 열기`: 코드 입력 페이지를 다시 연다. */
  openLoginPage(): Promise<void>;
  poll(attempt: number): Promise<Poll>;
  /** 기다리기를 멈추고 받은 로그인 정보(준비한 저장소 포함)를 버린다. */
  cancelLogin(): Promise<void>;
  /** 승인된 로그인으로 노트 저장소를 준비한다. 연결은 아직 하지 않는다. 실패하면 `PrepareError`. */
  prepare(attempt: number): Promise<PreparedRepo>;
  /**
   * 준비한 저장소로 연결한다. `merge`면 지금 노트 폴더의 노트를 저장소에 합친 뒤 연결하고 그 커밋을 올린다.
   * 합치기·연결이 실패하면 저장소 폴더를 되돌리고 `ConnectError`를 던진다(로그인은 그대로라 다시 시도할 수 있다. 되돌리지 못했으면 `undo`).
   * `pushFailed`: 연결은 됐지만 합친 노트를 GitHub에 올리지 못했다.
   */
  connect(attempt: number, merge: boolean): Promise<{ pushFailed: boolean }>;
  /** 로그아웃: 노트 폴더는 그대로 두고 GitHub에 올리는 것만 멈춘다. 연결 정보를 고쳐 쓰지 못하면 던진다. */
  logout(): Promise<void>;
  /** `GitHub에서 보기`: 연결된 계정의 노트 저장소 페이지. */
  openRepoPage(): Promise<void>;
  /** `Finder에서 보기`: 지금 노트 폴더. */
  openNotesFolder(): Promise<void>;
  /** `시작하기`: 창을 노트 창으로 키운다. */
  startNotes(): Promise<void>;
  /** 앱 메뉴의 `설정…`(⌘,)을 눌렀다. 그만 들으려면 돌려준 함수를 부른다. */
  onSettingsRequested(handler: () => void): () => void;
}
