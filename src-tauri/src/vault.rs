//! 노트 보관 폴더의 파일 읽기·쓰기. 화면은 이 결과만 받는다.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

const WELCOME_NAME: &str = "시작하기.md";
const WELCOME_TEXT: &str = "# 시작하기\n\n\
C2Kim Notes에 오신 것을 환영합니다.\n\n\
- 왼쪽 목록에서 노트를 고르면 바로 편집할 수 있습니다.\n\
- 입력을 멈추면 1초 뒤 자동으로 저장됩니다. 저장 버튼은 없습니다.\n\
- `새 노트`(⌘N, Windows는 Ctrl+N)로 노트를 만듭니다.\n\
- 커서가 있는 줄은 마크다운 원문이, 그 밖의 줄은 꾸며진 모습이 보입니다.\n\n\
노트는 문서 폴더의 `c2kim-notes`에 마크다운 파일로 남습니다.\n";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TreeNode {
    Folder {
        name: String,
        /// 보관 폴더 기준 상대 경로, `/` 구분.
        path: String,
        children: Vec<TreeNode>,
    },
    Note {
        /// 확장자를 뺀 파일명.
        name: String,
        path: String,
    },
}

/// 보관 폴더가 없으면 만들고 `시작하기.md`를 넣는다. 새로 만들었으면 true.
pub fn ensure_root(root: &Path) -> io::Result<bool> {
    if root.is_dir() {
        return Ok(false);
    }
    fs::create_dir_all(root)?;
    fs::write(root.join(WELCOME_NAME), WELCOME_TEXT)?;
    Ok(true)
}

/// 폴더와 `.md` 노트의 트리. `.`으로 시작하는 항목과 링크는 숨긴다.
/// 같은 폴더 안에서 폴더가 먼저, 각각 NFC·소문자 이름의 코드포인트 순이다.
pub fn list_tree(root: &Path) -> io::Result<Vec<TreeNode>> {
    read_dir_sorted(root, "")
}

fn read_dir_sorted(dir: &Path, rel: &str) -> io::Result<Vec<TreeNode>> {
    let mut folders = Vec::new();
    let mut notes = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            let children = read_dir_sorted(&entry.path(), &path)?;
            folders.push(TreeNode::Folder { name, path, children });
        } else if file_type.is_file() {
            if let Some(stem) = note_stem(&name) {
                notes.push(TreeNode::Note { name: stem.to_string(), path });
            }
        }
    }
    folders.sort_by_cached_key(|n| sort_key(n.name()));
    notes.sort_by_cached_key(|n| sort_key(n.name()));
    folders.extend(notes);
    Ok(folders)
}

/// `.md`(대소문자 무관) 파일이면 확장자를 뺀 이름.
pub(crate) fn note_stem(file_name: &str) -> Option<&str> {
    let (stem, ext) = file_name.rsplit_once('.')?;
    (ext.eq_ignore_ascii_case("md") && !stem.is_empty()).then_some(stem)
}

/// 정렬 키: NFC로 맞춘 소문자. 키가 같으면 원래 이름으로 순서를 고정한다.
fn sort_key(name: &str) -> (String, String) {
    (name.nfc().collect::<String>().to_lowercase(), name.to_string())
}

impl TreeNode {
    fn name(&self) -> &str {
        match self {
            TreeNode::Folder { name, .. } | TreeNode::Note { name, .. } => name,
        }
    }
}

/// 파일을 열 때 기억했다가 저장할 때 되돌리는 형식. 화면은 받은 그대로 돌려준다.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileFormat {
    pub crlf: bool,
    pub bom: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct NoteFile {
    /// 줄바꿈을 LF로 맞추고 BOM을 뗀 본문.
    pub content: String,
    pub format: FileFormat,
}

const BOM: &str = "\u{feff}";
const NEW_NOTE_NAME: &str = "제목 없음";

pub fn read_note(root: &Path, rel: &str) -> io::Result<NoteFile> {
    let path = resolve_note(root, rel)?;
    let text = String::from_utf8(fs::read(path)?)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "UTF-8이 아닌 파일"))?;
    let (bom, text) = match text.strip_prefix(BOM) {
        Some(rest) => (true, rest),
        None => (false, text.as_str()),
    };
    let crlf = text.contains("\r\n");
    let content = if crlf { text.replace("\r\n", "\n") } else { text.to_string() };
    Ok(NoteFile { content, format: FileFormat { crlf, bom } })
}

/// 입력한 글자 그대로 쓰고 줄바꿈·BOM만 열 때의 형식으로 되돌린다.
pub fn write_note(root: &Path, rel: &str, content: &str, format: FileFormat) -> io::Result<()> {
    let path = resolve_note(root, rel)?;
    let mut text = String::with_capacity(content.len() + BOM.len());
    if format.bom {
        text.push_str(BOM);
    }
    if format.crlf {
        text.push_str(&content.replace('\n', "\r\n"));
    } else {
        text.push_str(content);
    }
    fs::write(path, text)
}

/// `dir`(보관 폴더 기준, 최상위는 빈 문자열)에 빈 노트를 만들고 그 경로를 돌려준다.
/// 이미 있는 이름은 건너뛰고(`제목 없음 2.md` …) 있는 파일은 덮어쓰지 않는다.
pub fn create_note(root: &Path, dir: &str) -> io::Result<String> {
    let dir_path = resolve(root, dir, false)?;
    for n in 1..=9999 {
        let name = if n == 1 {
            format!("{NEW_NOTE_NAME}.md")
        } else {
            format!("{NEW_NOTE_NAME} {n}.md")
        };
        match fs::OpenOptions::new().write(true).create_new(true).open(dir_path.join(&name)) {
            Ok(_) => return Ok(if dir.is_empty() { name } else { format!("{dir}/{name}") }),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "새 노트 이름이 모두 쓰였다"))
}

fn resolve_note(root: &Path, rel: &str) -> io::Result<PathBuf> {
    if note_stem(rel.rsplit('/').next().unwrap_or("")).is_none() {
        return Err(invalid_path());
    }
    resolve(root, rel, true)
}

/// 화면이 준 상대 경로를 보관 폴더 안의 실제 경로로 바꾼다.
/// `..`·절대 경로·숨김 항목·보관 폴더 밖으로 이어지는 링크는 거절한다.
fn resolve(root: &Path, rel: &str, is_file: bool) -> io::Result<PathBuf> {
    let mut path = root.to_path_buf();
    if !rel.is_empty() {
        for part in rel.split('/') {
            let mut parts = Path::new(part).components();
            let single = matches!(parts.next(), Some(Component::Normal(_))) && parts.next().is_none();
            if !single || part.starts_with('.') {
                return Err(invalid_path());
            }
            path.push(part);
        }
    }
    let dir = if is_file { path.parent().unwrap_or(root) } else { &path };
    if !fs::canonicalize(dir)?.starts_with(fs::canonicalize(root)?) {
        return Err(invalid_path());
    }
    Ok(path)
}

fn invalid_path() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "보관 폴더 밖이거나 노트가 아닌 경로")
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// 테스트마다 새 임시 폴더. 실제 `~/Documents/c2kim-notes/`는 건드리지 않는다.
    pub struct TempDir(pub PathBuf);

    impl TempDir {
        pub fn new() -> Self {
            static N: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "c2kim-notes-test-{}-{}",
                std::process::id(),
                N.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        pub fn file(&self, rel: &str, bytes: &[u8]) -> PathBuf {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, bytes).unwrap();
            p
        }

        pub fn dir(&self, rel: &str) {
            std::fs::create_dir_all(self.0.join(rel)).unwrap();
        }

        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::TempDir;
    use super::*;

    fn names(nodes: &[TreeNode]) -> Vec<String> {
        nodes
            .iter()
            .map(|n| match n {
                TreeNode::Folder { name, .. } => format!("{name}/"),
                TreeNode::Note { name, .. } => name.clone(),
            })
            .collect()
    }

    #[test]
    fn folders_first_then_notes_hidden_and_non_md_skipped() {
        let t = TempDir::new();
        t.file("시작하기.md", b"");
        t.file("읽을 것.md", b"");
        t.file("메모.txt", b"");
        t.file(".git/config", b"");
        t.file(".숨김.md", b"");
        t.dir("일상");
        t.file("개발/문법 모음.md", b"");

        let tree = list_tree(t.path()).unwrap();
        assert_eq!(names(&tree), ["개발/", "일상/", "시작하기", "읽을 것"]);
    }

    #[test]
    fn nested_folders_have_relative_slash_paths() {
        let t = TempDir::new();
        t.file("개발/rust/소유권.md", b"");
        t.file("개발/git 명령어.md", b"");

        let tree = list_tree(t.path()).unwrap();
        let TreeNode::Folder { path, children, .. } = &tree[0] else { panic!("folder") };
        assert_eq!(path, "개발");
        assert_eq!(names(children), ["rust/", "git 명령어"]);
        let TreeNode::Folder { children: rust, .. } = &children[0] else { panic!("folder") };
        assert_eq!(
            rust,
            &vec![TreeNode::Note { name: "소유권".into(), path: "개발/rust/소유권.md".into() }]
        );
    }

    #[test]
    fn sort_is_nfc_lowercase_codepoint_digits_latin_hangul() {
        let t = TempDir::new();
        // "가나"를 자모로 분리한(NFD) 이름. NFC로 맞춰야 "가"와 "다" 사이에 온다.
        let nfd_gana = "\u{1100}\u{1161}\u{1102}\u{1161}";
        for name in ["다", "Banana", "apple", "10", "2", "가", nfd_gana] {
            t.file(&format!("{name}.md"), b"");
        }

        let tree = list_tree(t.path()).unwrap();
        assert_eq!(names(&tree), ["10", "2", "apple", "Banana", "가", nfd_gana, "다"]);
    }

    #[test]
    fn ensure_root_creates_folder_with_welcome_note_only_once() {
        let t = TempDir::new();
        let root = t.path().join("c2kim-notes");

        assert!(ensure_root(&root).unwrap());
        assert_eq!(names(&list_tree(&root).unwrap()), ["시작하기"]);

        fs::remove_file(root.join(WELCOME_NAME)).unwrap();
        assert!(!ensure_root(&root).unwrap());
        assert!(list_tree(&root).unwrap().is_empty());
    }

    #[test]
    fn empty_folder_is_listed_with_no_children() {
        let t = TempDir::new();
        t.dir("빈 폴더");
        let tree = list_tree(t.path()).unwrap();
        assert_eq!(
            tree,
            vec![TreeNode::Folder { name: "빈 폴더".into(), path: "빈 폴더".into(), children: vec![] }]
        );
    }
}

#[cfg(test)]
mod file_tests {
    use super::test_support::TempDir;
    use super::*;

    const LF: FileFormat = FileFormat { crlf: false, bom: false };

    #[test]
    fn crlf_and_bom_come_back_and_other_bytes_stay() {
        let t = TempDir::new();
        let file = t.file("윈도.md", "\u{feff}# 제목\r\n\r\n본문  \r\n- [ ] 할 일\r\n".as_bytes());

        let note = read_note(t.path(), "윈도.md").unwrap();
        assert_eq!(note.content, "# 제목\n\n본문  \n- [ ] 할 일\n");
        assert_eq!(note.format, FileFormat { crlf: true, bom: true });

        let edited = note.content.replace("할 일", "할 일!");
        write_note(t.path(), "윈도.md", &edited, note.format).unwrap();
        assert_eq!(
            fs::read(file).unwrap(),
            "\u{feff}# 제목\r\n\r\n본문  \r\n- [ ] 할 일!\r\n".as_bytes()
        );
    }

    #[test]
    fn writes_exactly_what_was_typed() {
        let t = TempDir::new();
        let file = t.file("a.md", b"");
        let typed = "*  기울임*\n\n\n  -   목록\t\n#제목 아님";
        write_note(t.path(), "a.md", typed, LF).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), typed);
        assert_eq!(read_note(t.path(), "a.md").unwrap().content, typed);
    }

    #[test]
    #[cfg(unix)]
    fn paths_outside_the_vault_or_not_notes_are_rejected() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        fs::create_dir_all(root.join("개발")).unwrap();
        t.file("밖.md", b"secret");
        t.file("vault/.git/x.md", b"");
        t.file("vault/메모.txt", b"");
        std::os::unix::fs::symlink(t.path(), root.join("링크")).unwrap();

        for rel in ["../밖.md", "개발/../../밖.md", "/밖.md", ".git/x.md", "메모.txt", "", "개발//a.md", "링크/밖.md"] {
            let err = read_note(&root, rel).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "read {rel}");
            let err = write_note(&root, rel, "x", LF).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "write {rel}");
        }
        for dir in ["..", "개발/..", "/", ".git", "링크"] {
            assert_eq!(create_note(&root, dir).unwrap_err().kind(), io::ErrorKind::InvalidInput, "create {dir}");
        }
        assert_eq!(fs::read(t.path().join("밖.md")).unwrap(), b"secret");
    }

    #[test]
    fn write_to_read_only_file_fails_and_keeps_content() {
        let t = TempDir::new();
        let file = t.file("잠김.md", b"old");
        let mut perm = fs::metadata(&file).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&file, perm).unwrap();

        assert!(write_note(t.path(), "잠김.md", "new", LF).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"old");
    }

    #[test]
    fn non_utf8_note_is_an_error() {
        let t = TempDir::new();
        t.file("깨짐.md", &[0xff, 0xfe, 0x00]);
        assert_eq!(read_note(t.path(), "깨짐.md").unwrap_err().kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn new_note_numbers_names_and_never_overwrites() {
        let t = TempDir::new();
        t.dir("일상");
        assert_eq!(create_note(t.path(), "일상").unwrap(), "일상/제목 없음.md");
        assert_eq!(create_note(t.path(), "일상").unwrap(), "일상/제목 없음 2.md");

        t.file("제목 없음.md", b"keep");
        assert_eq!(create_note(t.path(), "").unwrap(), "제목 없음 2.md");
        assert_eq!(fs::read(t.path().join("제목 없음.md")).unwrap(), b"keep");
        assert_eq!(fs::read(t.path().join("제목 없음 2.md")).unwrap(), b"");
    }

    #[test]
    fn new_note_in_missing_folder_fails() {
        let t = TempDir::new();
        assert!(create_note(t.path(), "없는 폴더").is_err());
        assert!(list_tree(t.path()).unwrap().is_empty());
    }
}
