// 브라우저 모드가 Rust `vault`와 같게 따르는 규칙. 바꾸면 두 곳을 함께 바꾼다.

export const NEW_NOTE_NAME = "제목 없음";
export const NEW_FOLDER_NAME = "새 폴더";

export function isHidden(name: string): boolean {
  return name.startsWith(".");
}

/** `.md`(대소문자 무관) 파일이면 확장자를 뺀 이름. */
export function noteStem(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return null;
  return fileName.slice(dot + 1).toLowerCase() === "md" ? fileName.slice(0, dot) : null;
}

/** NFC·소문자 이름의 코드포인트 순. 같으면 원래 이름 순. */
export function compareNames(a: string, b: string): number {
  return compareCodePoints(sortKey(a), sortKey(b)) || compareCodePoints(a, b);
}

/** 쓸 수 없는 이름: 비었거나, `/ \\ : * ? " < > |`가 있거나, `.`으로 시작하거나 끝난다(숨김 항목·Windows·GitHub 문제). */
export function isInvalidName(name: string): boolean {
  return name === "" || name.startsWith(".") || name.endsWith(".") || /[/\\:*?"<>|]/.test(name);
}

/** 같은 이름인지: NFC로 맞추고 대소문자를 가리지 않는다(macOS 파일 시스템과 같게). */
export function isSameName(a: string, b: string): boolean {
  return sortKey(a) === sortKey(b);
}

function sortKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** `제목 없음.md`, `제목 없음 2.md` … 가운데 아직 없는 첫 이름. */
export function newNoteFileName(exists: (fileName: string) => boolean): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${NEW_NOTE_NAME}.md` : `${NEW_NOTE_NAME} ${n}.md`;
    if (!exists(name)) return name;
  }
}

/** `새 폴더`, `새 폴더 2` … 가운데 아직 없는 첫 이름. */
export function newFolderName(exists: (name: string) => boolean): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? NEW_FOLDER_NAME : `${NEW_FOLDER_NAME} ${n}`;
    if (!exists(name)) return name;
  }
}

/** 휴지통 폴더(보관 폴더 맨 위). `.`으로 시작해 목록에 섞이지 않는다. */
export const TRASH_DIR = ".trash";

/** 파일 이름 길이 제한(UTF-8 바이트). macOS·Linux의 한 경로 조각 한도. */
const NAME_MAX_BYTES = 255;

/**
 * 휴지통 안의 이름: 원래 이름, 이미 있으면 `메모 2`·`메모 2.md` …(노트는 확장자 앞에 번호).
 * 번호를 붙여 길이 제한을 넘으면 이름 부분을 글자 경계에서 줄인다.
 */
export function trashFileName(fileName: string, isFolder: boolean, exists: (name: string) => boolean): string {
  const dot = isFolder ? -1 : fileName.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [fileName.slice(0, dot), fileName.slice(dot)] : [fileName, ""];
  const encoder = new TextEncoder();
  for (let n = 1; ; n++) {
    let name = fileName;
    if (n > 1) {
      const suffix = ` ${n}${ext}`;
      let room = NAME_MAX_BYTES - encoder.encode(suffix).length;
      let cut = "";
      for (const ch of stem) {
        room -= encoder.encode(ch).length;
        if (room < 0) break;
        cut += ch;
      }
      name = cut + suffix;
    }
    if (!exists(name)) return name;
  }
}

/** 노트의 새 파일 이름: 원래 파일의 확장자(`.md`·`.MD` …)를 그대로 붙인다. */
export function noteFileName(name: string, oldFileName: string): string {
  return `${name}${oldFileName.slice(oldFileName.lastIndexOf("."))}`;
}

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** `path`가 `entry` 자신이거나 그 아래면 `entry`를 `to`로 바꾼 경로, 아니면 null. */
export function remapPath(path: string, entry: string, to: string): string | null {
  if (path === entry) return to;
  return path.startsWith(`${entry}/`) ? to + path.slice(entry.length) : null;
}

/**
 * 끌던 항목을 놓으면 들어갈 폴더(최상위는 ""), 놓을 수 없으면 null.
 * 폴더 줄 위 → 그 폴더, 노트 줄 위 → 그 노트가 든 폴더, 빈 곳(`over` 없음) → 최상위.
 * 지금 든 폴더(옮길 것이 없다)와, 폴더를 끌 때 그 폴더 자신과 그 아래로는 놓을 수 없다.
 */
export function dropDir(dragged: { path: string }, over: { kind: "folder" | "note"; path: string } | null): string | null {
  const dir = restoreDir(over);
  if (dir === parentDir(dragged.path) || remapPath(dir, dragged.path, "") !== null) return null;
  return dir;
}

/**
 * 휴지통 항목을 놓으면 되살아날 폴더: 폴더 줄 위 → 그 폴더, 노트 줄 위 → 그 노트가 든 폴더, 빈 곳 → 최상위.
 * 휴지통 항목은 목록의 어느 폴더에도 들어 있지 않으므로 거절하는 곳이 없다.
 */
export function restoreDir(over: { kind: "folder" | "note"; path: string } | null): string {
  return !over ? "" : over.kind === "folder" ? over.path : parentDir(over.path);
}

export function parentDir(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}
