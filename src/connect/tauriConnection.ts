import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PrepareError, type Connection, type ConnectionMode, type LoginCode, type Poll } from "./types";

export const tauriConnection: Connection = {
  status: () => invoke<ConnectionMode>("connection_status"),
  useLocal: () => invoke("use_local"),
  startLogin: () => invoke<LoginCode>("auth_start"),
  openLoginPage: () => invoke("open_login_page"),
  poll: (attempt) => invoke<Poll>("auth_poll", { attempt }),
  cancelLogin: () => invoke("auth_cancel"),
  async prepare(attempt) {
    try {
      await invoke("prepare_repo", { attempt });
    } catch (e) {
      throw new PrepareError((e as { kind?: string } | null)?.kind === "public" ? "public" : "other");
    }
  },
  startNotes: () => invoke("start_notes"),
  disconnect: () => invoke("disconnect"),
  onDisconnectRequested: (handler) => listenMenu("disconnect-requested", handler),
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
