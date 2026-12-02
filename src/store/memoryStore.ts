import { compareNames, isHidden, joinPath, newNoteFileName, noteStem, parentDir } from "./rules";
import { SEED_DIRS, SEED_FILES } from "./seed";
import type { NoteStore, TreeNode } from "./types";

const LF = { crlf: false, bom: false };
const SAVE_DELAY_MS = 500;

/**
 * Tauri 없이 브라우저로 화면을 열 때 쓰는 메모리 저장소. 실제 앱과 같은 정렬·숨김·새 이름 규칙을 따른다.
 * `failSave`면 저장이 늘 실패한다(`?failSave=1`).
 */
export function createMemoryStore({ failSave = false } = {}): NoteStore {
  const dirs = new Set(SEED_DIRS);
  const files = new Map(Object.entries(SEED_FILES));

  function childrenOf(dir: string): TreeNode[] {
    const folders: TreeNode[] = [];
    const notes: TreeNode[] = [];
    for (const d of dirs) {
      const name = d.slice(dir ? dir.length + 1 : 0);
      if (parentDir(d) !== dir || isHidden(name)) continue;
      folders.push({ kind: "folder", name, path: d, children: childrenOf(d) });
    }
    for (const f of files.keys()) {
      const fileName = f.slice(dir ? dir.length + 1 : 0);
      const stem = noteStem(fileName);
      if (parentDir(f) !== dir || isHidden(fileName) || stem === null) continue;
      notes.push({ kind: "note", name: stem, path: f });
    }
    const byName = (a: TreeNode, b: TreeNode) => compareNames(a.name, b.name);
    return [...folders.sort(byName), ...notes.sort(byName)];
  }

  function noteFile(path: string): string {
    if (!files.has(path) || noteStem(path.slice(path.lastIndexOf("/") + 1)) === null) {
      throw new Error(`노트가 아닌 경로: ${path}`);
    }
    return path;
  }

  return {
    async listTree() {
      return childrenOf("");
    },
    async readNote(path) {
      return { content: files.get(noteFile(path))!, format: LF };
    },
    async writeNote(path, content) {
      noteFile(path);
      await new Promise((r) => setTimeout(r, SAVE_DELAY_MS));
      if (failSave) throw new Error("저장 실패(?failSave=1)");
      files.set(path, content);
    },
    async createNote(dir) {
      if (dir && !dirs.has(dir)) throw new Error(`없는 폴더: ${dir}`);
      const name = newNoteFileName((n) => files.has(joinPath(dir, n)));
      const path = joinPath(dir, name);
      files.set(path, "");
      return path;
    },
  };
}
