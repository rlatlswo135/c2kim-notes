//! 나중에 연결할 때 이 Mac에서 쓰던 노트 폴더를 저장소 폴더에 합친다(story.md 범위 4). 합치기는 복사다:
//! 쓰던 폴더의 원본은 지우지 않고, 저장소 폴더의 것은 어느 것도 덮어쓰지 않는다.

use crate::vault::{WELCOME_TEXT, note_stem, numbered_name, same_name_key};
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const WELCOME_NAME: &str = "시작하기.md";
/// 설정 폴더. 숨김 항목이지만 저장소에 없을 때만 통째로 가져온다.
const SETTINGS_DIR: &str = ".c2kim";

/// 이번 합치기로 저장소 폴더에 새로 생긴 것. `files`는 저장소 폴더 기준 상대 경로(`/` 구분)로 커밋에 담는다.
#[derive(Debug, Default)]
pub struct Copied {
    pub files: Vec<String>,
    /// 새로 만든 파일과 폴더(만든 순서). 되돌릴 때 거꾸로 지운다.
    created: Vec<PathBuf>,
}

impl Copied {
    pub fn is_empty(&self) -> bool {
        self.created.is_empty()
    }
}

/// 노트 폴더에 보이는 노트 수(목록과 같은 규칙: 숨김 항목·링크·`.md`가 아닌 파일은 세지 않는다).
/// 앱이 넣은 그대로의 `시작하기`는 세지 않는다. 폴더가 없으면 0이다.
pub fn count_notes(root: &Path) -> io::Result<usize> {
    fn count(dir: &Path) -> io::Result<usize> {
        let mut n = 0;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else { continue };
            if name.starts_with('.') {
                continue;
            }
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                n += count(&entry.path())?;
            } else if file_type.is_file() && note_stem(&name).is_some() {
                n += 1;
            }
        }
        Ok(n)
    }
    match count(root) {
        Ok(n) => Ok(n.saturating_sub(usize::from(is_pristine_welcome(&root.join(WELCOME_NAME))))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e),
    }
}

/// 앱이 넣은 그대로(내용이 처음 그대로)의 `시작하기.md`인지.
fn is_pristine_welcome(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) && fs::read(path).is_ok_and(|bytes| bytes == WELCOME_TEXT.as_bytes())
}

/**
 * 쓰던 노트 폴더(`src`)의 보이는 폴더와 그 안의 파일 전부(`.md`가 아닌 파일 포함)를 저장소 폴더(`dst`)의 같은 자리에 복사한다.
 * - 폴더는 같은 이름(NFC·대소문자 무시)이면 합친다. 같은 이름의 파일이 내용까지 같으면 하나만 둔다. 다르면 가져오는 쪽에
 *   번호를 붙인다(`장보기 2.md`). 저장소 폴더의 것은 덮어쓰지 않는다.
 * - `.`으로 시작하는 것(휴지통, `.git`)과 링크는 가져오지 않는다. 설정 폴더 `.c2kim`만 저장소에 없을 때 통째로 가져온다.
 * - 처음 그대로의 `시작하기.md`는 가져오지 않는다.
 * - 도중에 실패하면 이번에 만든 것을 지우고 오류를 돌려준다(저장소 폴더의 원래 파일은 그대로). 두 폴더가 같으면 아무것도 하지 않는다.
 */
pub fn copy_into(src: &Path, dst: &Path) -> io::Result<Copied> {
    let mut copied = Copied::default();
    if fs::canonicalize(src)? == fs::canonicalize(dst)? {
        return Ok(copied);
    }
    match copy_root(src, dst, &mut copied) {
        Ok(()) => Ok(copied),
        Err(e) => {
            undo(&copied);
            Err(e)
        }
    }
}

/// 이번 합치기로 만든 것을 지운다(만든 반대 순서로). 그사이 누가 넣은 것이 있는 폴더는 남는다.
pub fn undo(copied: &Copied) {
    for path in copied.created.iter().rev() {
        let _ = match fs::symlink_metadata(path) {
            Ok(meta) if meta.is_dir() => fs::remove_dir(path),
            Ok(_) => fs::remove_file(path),
            Err(_) => Ok(()),
        };
    }
}

fn copy_root(src: &Path, dst: &Path, copied: &mut Copied) -> io::Result<()> {
    for (name, path, kind) in visible_entries(src, true)? {
        if same_name_key(&name) == same_name_key(WELCOME_NAME) && is_pristine_welcome(&path) {
            continue;
        }
        if name == SETTINGS_DIR {
            if kind == Kind::Dir && find_same_name(dst, &name)?.is_none() {
                let to = dst.join(&name);
                fs::create_dir(&to)?;
                copied.created.push(to.clone());
                copy_all(&path, &to, &name, copied)?;
            }
            continue;
        }
        copy_entry(&path, dst, "", &name, kind, copied)?;
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Dir,
    File,
}

/// 폴더 안의 폴더와 보통 파일을 이름 순으로. 링크와 이름이 글자가 아닌 것은 뺀다. `settings`면 `.c2kim`도 넣는다.
fn visible_entries(dir: &Path, settings: bool) -> io::Result<Vec<(String, PathBuf, Kind)>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') && !(settings && name == SETTINGS_DIR) {
            continue;
        }
        let file_type = entry.file_type()?;
        let kind = if file_type.is_dir() {
            Kind::Dir
        } else if file_type.is_file() {
            Kind::File
        } else {
            continue;
        };
        entries.push((name, entry.path(), kind));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(entries)
}

/// `src`(폴더나 파일)를 `dst_dir`에 넣는다. `rel`은 `dst_dir`의 저장소 폴더 기준 경로다.
fn copy_entry(src: &Path, dst_dir: &Path, rel: &str, name: &str, kind: Kind, copied: &mut Copied) -> io::Result<()> {
    let existing = find_same_name(dst_dir, name)?;
    let existing_meta = existing.as_ref().map(|n| fs::symlink_metadata(dst_dir.join(n))).transpose()?;
    match kind {
        Kind::Dir => {
            let into = match (&existing, &existing_meta) {
                // 같은 이름의 폴더면 그 안에 합친다(이름은 저장소 쪽 그대로).
                (Some(found), Some(meta)) if meta.is_dir() => found.to_string_lossy().into_owned(),
                (None, _) => create_dir(dst_dir, name, copied)?,
                _ => create_numbered_dir(dst_dir, name, copied)?,
            };
            let to = dst_dir.join(&into);
            let rel = join_rel(rel, &into);
            for (child, path, kind) in visible_entries(src, false)? {
                copy_entry(&path, &to, &rel, &child, kind, copied)?;
            }
            Ok(())
        }
        Kind::File => {
            let target = match (&existing, &existing_meta) {
                (None, _) => name.to_string(),
                (Some(found), Some(meta)) if meta.is_file() && same_content(src, &dst_dir.join(found))? => return Ok(()),
                _ => free_numbered_name(dst_dir, name)?,
            };
            match copy_file(src, &dst_dir.join(&target), copied) {
                // 비교한 뒤 그 이름이 생겼으면 다음 번호로.
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    let target = free_numbered_name(dst_dir, name)?;
                    copy_file(src, &dst_dir.join(&target), copied)?;
                    copied.files.push(join_rel(rel, &target));
                }
                Err(e) => return Err(e),
                Ok(()) => copied.files.push(join_rel(rel, &target)),
            }
            Ok(())
        }
    }
}

/// `.c2kim`처럼 통째로 가져오는 폴더: 안의 것(숨김 포함, 링크 제외)을 모두 새로 만든다.
fn copy_all(src: &Path, dst: &Path, rel: &str, copied: &mut Copied) -> io::Result<()> {
    let mut entries: Vec<_> = fs::read_dir(src)?.collect::<io::Result<_>>()?;
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let name = entry.file_name();
        let Some(text) = name.to_str() else { continue };
        let file_type = entry.file_type()?;
        let to = dst.join(&name);
        if file_type.is_dir() {
            fs::create_dir(&to)?;
            copied.created.push(to.clone());
            copy_all(&entry.path(), &to, &join_rel(rel, text), copied)?;
        } else if file_type.is_file() {
            copy_file(&entry.path(), &to, copied)?;
            copied.files.push(join_rel(rel, text));
        }
    }
    Ok(())
}

/// 새 파일로만 복사한다(있으면 `AlreadyExists`). 도중에 실패하면 반쯤 쓴 파일을 지운다.
fn copy_file(src: &Path, dst: &Path, copied: &mut Copied) -> io::Result<()> {
    let mut from = fs::File::open(src)?;
    let mut to = fs::OpenOptions::new().write(true).create_new(true).open(dst)?;
    copied.created.push(dst.to_path_buf());
    io::copy(&mut from, &mut to)?;
    to.sync_all()
}

fn create_dir(dir: &Path, name: &str, copied: &mut Copied) -> io::Result<String> {
    let to = dir.join(name);
    fs::create_dir(&to)?;
    copied.created.push(to);
    Ok(name.to_string())
}

fn create_numbered_dir(dir: &Path, name: &str, copied: &mut Copied) -> io::Result<String> {
    for n in 2..=9999 {
        let candidate = numbered_name(name, n, "");
        if find_same_name(dir, &candidate)?.is_some() {
            continue;
        }
        match create_dir(dir, &candidate, copied) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => return result,
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "번호 붙인 이름이 모두 쓰였다"))
}

/// 확장자 앞에 번호를 붙인 이름 가운데 아직 없는 것(`장보기 2.md`, `그림 2.png`).
fn free_numbered_name(dir: &Path, name: &str) -> io::Result<String> {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    for n in 2..=9999 {
        let candidate = numbered_name(stem, n, ext);
        if find_same_name(dir, &candidate)?.is_none() {
            return Ok(candidate);
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "번호 붙인 이름이 모두 쓰였다"))
}

/// `dir`에서 `name`과 같은 이름(NFC·대소문자 무시, 숨김 포함)의 항목의 실제 이름.
fn find_same_name(dir: &Path, name: &str) -> io::Result<Option<OsString>> {
    let key = same_name_key(name);
    for entry in fs::read_dir(dir)? {
        let entry_name = entry?.file_name();
        if same_name_key(&entry_name.to_string_lossy()) == key {
            return Ok(Some(entry_name));
        }
    }
    Ok(None)
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    if fs::metadata(a)?.len() != fs::metadata(b)?.len() {
        return Ok(false);
    }
    Ok(fs::read(a)? == fs::read(b)?)
}

fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;
    use std::fs;

    fn read(path: PathBuf) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn a_same_named_note_with_other_content_is_numbered_and_nothing_is_overwritten() {
        let t = TempDir::new();
        t.file("local/일상/장보기.md", "- 우유\n".as_bytes());
        t.file("repo/일상/장보기.md", "- 두부\n".as_bytes());
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let copied = copy_into(&local, &repo).unwrap();
        assert_eq!(copied.files, ["일상/장보기 2.md"]);
        assert_eq!(read(repo.join("일상/장보기.md")), "- 두부\n");
        assert_eq!(read(repo.join("일상/장보기 2.md")), "- 우유\n");
        assert_eq!(read(local.join("일상/장보기.md")), "- 우유\n");
    }

    #[test]
    fn folders_merge_same_content_stays_single_and_other_files_come_along() {
        let t = TempDir::new();
        t.file("local/회의록.md", "같다".as_bytes());
        t.file("local/개발/rust/소유권.md", "값의 주인".as_bytes());
        t.file("local/개발/그림.png", b"png");
        t.file("local/메모.txt", "숨겨진 파일".as_bytes());
        // 대소문자·정규화만 다른 같은 폴더.
        t.file("local/Dev/a.md", b"a");
        t.file("repo/회의록.md", "같다".as_bytes());
        t.file("repo/개발/git.md", b"git");
        t.file("repo/dev/b.md", b"b");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let mut files = copy_into(&local, &repo).unwrap().files;
        files.sort();
        assert_eq!(files, ["dev/a.md", "개발/rust/소유권.md", "개발/그림.png", "메모.txt"]);
        assert_eq!(read(repo.join("회의록.md")), "같다");
        assert!(!repo.join("회의록 2.md").exists());
        assert!(repo.join("개발/git.md").is_file() && repo.join("dev/b.md").is_file());
        assert!(!repo.join("Dev 2").exists());
        // 원본은 그대로다.
        assert_eq!(read(local.join("개발/rust/소유권.md")), "값의 주인");
    }

    #[test]
    fn a_folder_and_a_file_with_the_same_name_are_both_kept() {
        let t = TempDir::new();
        t.file("local/자료/a.md", b"a");
        t.file("repo/자료", b"file");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));
        assert_eq!(copy_into(&local, &repo).unwrap().files, ["자료 2/a.md"]);
        assert_eq!(fs::read(repo.join("자료")).unwrap(), b"file");
    }

    #[test]
    fn hidden_things_stay_and_settings_come_only_when_the_repository_has_none() {
        let t = TempDir::new();
        t.file("local/.trash/지운 노트.md", b"x");
        t.file("local/.git/config", b"[core]");
        t.file("local/.c2kim/settings.json", b"{\"theme\":\"dark\"}");
        t.file("local/.c2kim/themes/종이.json", b"{}");
        t.file("local/노트.md", b"n");
        t.dir("repo");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let mut files = copy_into(&local, &repo).unwrap().files;
        files.sort();
        assert_eq!(files, [".c2kim/settings.json", ".c2kim/themes/종이.json", "노트.md"]);
        assert!(!repo.join(".trash").exists() && !repo.join(".git").exists());

        // 저장소에 설정이 있으면 그쪽을 그대로 쓴다.
        let t2 = TempDir::new();
        t2.file("local/.c2kim/settings.json", b"{\"theme\":\"dark\"}");
        t2.file("repo/.c2kim/settings.json", b"{\"theme\":\"light\"}");
        let (local, repo) = (t2.path().join("local"), t2.path().join("repo"));
        assert!(copy_into(&local, &repo).unwrap().files.is_empty());
        assert_eq!(read(repo.join(".c2kim/settings.json")), "{\"theme\":\"light\"}");
    }

    #[test]
    fn the_untouched_welcome_note_is_neither_counted_nor_copied() {
        let t = TempDir::new();
        t.file("local/시작하기.md", WELCOME_TEXT.as_bytes());
        t.file("local/읽을 것.md", b"r");
        t.file("local/개발/git.md", b"g");
        t.file("local/메모.txt", b"t");
        t.file("local/.trash/x.md", b"x");
        let local = t.path().join("local");
        assert_eq!(count_notes(&local).unwrap(), 2);
        assert_eq!(count_notes(&t.path().join("없음")).unwrap(), 0);

        t.file("repo/시작하기.md", "내가 고친 시작하기".as_bytes());
        let repo = t.path().join("repo");
        let mut files = copy_into(&local, &repo).unwrap().files;
        files.sort();
        assert_eq!(files, ["개발/git.md", "메모.txt", "읽을 것.md"]);
        assert_eq!(read(repo.join("시작하기.md")), "내가 고친 시작하기");

        // 고친 `시작하기`는 노트다.
        fs::write(local.join("시작하기.md"), "고쳤다").unwrap();
        assert_eq!(count_notes(&local).unwrap(), 3);
    }

    #[test]
    #[cfg(unix)]
    fn a_failed_copy_removes_only_what_it_made() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempDir::new();
        t.file("local/a.md", b"a");
        t.file("local/새 폴더/b.md", b"b");
        let unreadable = t.file("local/z.md", b"z");
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();
        t.file("repo/원래.md", b"keep");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let failed = copy_into(&local, &repo);
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(failed.is_err());
        let left: Vec<_> = fs::read_dir(&repo).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["원래.md"]);

        // 끝난 합치기도 되돌릴 수 있다.
        let copied = copy_into(&local, &repo).unwrap();
        undo(&copied);
        let left: Vec<_> = fs::read_dir(&repo).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["원래.md"]);
    }

    #[test]
    fn the_same_folder_is_left_alone() {
        let t = TempDir::new();
        t.file("notes/a.md", b"a");
        let notes = t.path().join("notes");
        assert!(copy_into(&notes, &notes).unwrap().is_empty());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 1);
    }
}
