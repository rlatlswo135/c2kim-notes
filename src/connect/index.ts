import { createFakeConnection } from "./fakeConnection";
import { tauriConnection } from "./tauriConnection";
import type { Connection } from "./types";

export { ConnectError, PrepareError } from "./types";
export type { Connection, ConnectionInfo, ConnectionMode, LoginCode, Poll, PreparedRepo } from "./types";

/** 실제 앱이면 Rust 명령, 브라우저(개발 서버)면 주소의 `fresh`·`conn`·`auth`·`repo`·`remote`·`merge`로 고르는 가짜 GitHub. */
export const connection: Connection =
  "__TAURI_INTERNALS__" in window ? tauriConnection : createFakeConnection(new URLSearchParams(location.search));
