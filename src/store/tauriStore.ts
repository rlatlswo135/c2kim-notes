import { invoke } from "@tauri-apps/api/core";
import type { FileFormat, NoteFile, NoteStore, TreeNode } from "./types";

export const tauriStore: NoteStore = {
  listTree: () => invoke<TreeNode[]>("list_tree"),
  readNote: (path) => invoke<NoteFile>("read_note", { path }),
  writeNote: (path: string, content: string, format: FileFormat) =>
    invoke<void>("write_note", { path, content, format }),
  createNote: (dir) => invoke<string>("create_note", { dir }),
};
