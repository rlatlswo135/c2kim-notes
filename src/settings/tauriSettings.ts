import { call } from "../store/tauriStore";
import type { JsonObject, SettingsStore, ThemeFile } from "./types";

export const tauriSettings: SettingsStore = {
  read: () => call<JsonObject | null>("read_settings"),
  update: (edits) => call<void>("update_settings", { edits }),
  reset: (settings) => call<void>("reset_settings", { settings }),
  listThemes: () => call<ThemeFile[]>("list_themes"),
  saveTheme: (name, theme) => call<void>("save_theme", { name, theme }),
  deleteTheme: (file) => call<void>("delete_theme", { file }),
  importTheme: () => call<string | null>("import_theme"),
  openSettingsFile: (settings) => call<void>("open_settings_file", { settings }),
  openThemesFolder: () => call<void>("open_themes_folder"),
  onWindowFocus(handler) {
    let unlisten: (() => void) | undefined;
    let stopped = false;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) =>
        getCurrentWindow().onFocusChanged(({ payload: focused }) => {
          if (focused) handler();
        }),
      )
      .then((off) => {
        if (stopped) off();
        else unlisten = off;
      });
    return () => {
      stopped = true;
      unlisten?.();
    };
  },
};
