import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ConnectError,
  PrepareError,
  type Connection,
  type ConnectionInfo,
  type ConnectionMode,
  type LoginCode,
  type Poll,
  type PreparedRepo,
} from "./types";

export const tauriConnection: Connection = {
  status: () => invoke<ConnectionMode>("connection_status"),
  info: () => invoke<ConnectionInfo>("connection_info"),
  useLocal: () => invoke("use_local"),
  startLogin: () => invoke<LoginCode>("auth_start"),
  openLoginPage: () => invoke("open_login_page"),
  poll: (attempt) => invoke<Poll>("auth_poll", { attempt }),
  cancelLogin: () => invoke("auth_cancel"),
  async prepare(attempt) {
    try {
      return await invoke<PreparedRepo>("prepare_repo", { attempt });
    } catch (e) {
      throw new PrepareError((e as { kind?: string } | null)?.kind === "public" ? "public" : "other");
    }
  },
  async connect(attempt, merge) {
    try {
      return await invoke<{ pushFailed: boolean }>("connect_repo", { attempt, merge });
    } catch (e) {
      throw new ConnectError((e as { kind?: string } | null)?.kind === "undo" ? "undo" : "other");
    }
  },
  logout: () => invoke("logout"),
  openRepoPage: () => invoke("open_repo_page"),
  openNotesFolder: () => invoke("open_notes_folder"),
  startNotes: () => invoke("start_notes"),
  onSettingsRequested: (handler) => listenMenu("settings-requested", handler),
};

/** 앱 메뉴가 보내는 이벤트를 듣는다. 듣기가 준비되기 전에 그만두면 준비된 뒤 바로 그만둔다. */
function listenMenu(event: string, handler: () => void): () => void {
  let unlisten: (() => void) | undefined;
  let stopped = false;
  void listen(event, handler).then((off) => {
    if (stopped) off();
    else unlisten = off;
  });
  return () => {
    stopped = true;
    unlisten?.();
  };
}
