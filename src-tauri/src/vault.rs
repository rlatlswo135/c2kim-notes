//! 노트 보관 폴더의 파일 읽기·쓰기. 화면은 이 결과만 받는다.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

const WELCOME_NAME: &str = "시작하기.md";
const WELCOME_TEXT: &str = "# 시작하기\n\n\
C2Kim Notes에 오신 것을 환영합니다.\n\n\
- 왼쪽 목록에서 노트를 고르면 바로 편집할 수 있습니다.\n\
- 입력을 멈추면 1초 뒤 자동으로 저장됩니다. 저장 버튼은 없습니다.\n\
- `새 노트`(⌘N)로 노트를 만듭니다.\n\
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
