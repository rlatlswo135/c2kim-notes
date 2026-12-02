/** 보관 폴더 기준 상대 경로, `/` 구분. Rust `vault::TreeNode`와 같은 모양이다. */
export type TreeNode =
  | { kind: "folder"; name: string; path: string; children: TreeNode[] }
  | { kind: "note"; name: string; path: string };

/** 열 때 기억했다가 저장할 때 그대로 돌려주는 파일 형식. */
export interface FileFormat {
  crlf: boolean;
  bom: boolean;
}

export interface NoteFile {
  content: string;
  format: FileFormat;
}

/** 노트 파일을 읽고 쓰는 곳. 실제 앱은 Rust, 브라우저 모드는 메모리. */
export interface NoteStore {
  listTree(): Promise<TreeNode[]>;
  readNote(path: string): Promise<NoteFile>;
  writeNote(path: string, content: string, format: FileFormat): Promise<void>;
  /** `dir`(최상위는 "")에 빈 노트를 만들고 그 경로를 돌려준다. */
  createNote(dir: string): Promise<string>;
}
