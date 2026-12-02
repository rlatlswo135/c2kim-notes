// 브라우저 모드가 Rust `vault`와 같게 따르는 규칙. 바꾸면 두 곳을 함께 바꾼다.

export const NEW_NOTE_NAME = "제목 없음";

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

export function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

export function parentDir(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}
