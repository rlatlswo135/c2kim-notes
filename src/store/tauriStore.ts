import { invoke } from "@tauri-apps/api/core";
import {
  StoreError,
  type FileFormat,
  type NoteFile,
  type NoteStore,
  type SearchResult,
  type StoreErrorKind,
  type TreeNode,
} from "./types";

/** Rust 명령의 오류(`{kind, message}`)를 `StoreError`로 바꿔 던진다. */
export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const { kind, message } = (e ?? {}) as { kind?: StoreErrorKind; message?: string };
    throw new StoreError(kind ?? "other", message ?? String(e));
  }
}

export const tauriStore: NoteStore = {
  listTree: () => call<TreeNode[]>("list_tree"),
  readNote: (path) => call<NoteFile>("read_note", { path }),
  writeNote: (path: string, content: string, format: FileFormat) =>
    call<void>("write_note", { path, content, format }),
  createNote: (dir) => call<string>("create_note", { dir }),
  createFolder: (dir) => call<string>("create_folder", { dir }),
  rename: (path, name) => call<string>("rename_entry", { path, name }),
  move: (path, dir) => call<string>("move_entry", { path, dir }),
  listTrash: () => call<TreeNode[]>("list_trash"),
  trash: (path) => call<string>("trash_entry", { path }),
  restore: (name, dir) => call<string>("restore_entry", { name, dir }),
  purge: (name) => call<void>("purge_entry", { name }),
  emptyTrash: () => call<void>("empty_trash"),
  search: (query) => call<SearchResult>("search_notes", { query }),
};
