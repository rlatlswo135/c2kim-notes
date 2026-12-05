//! 나중에 연결할 때 이 Mac에서 쓰던 노트 폴더를 저장소 폴더에 합친다(story.md 범위 4). 합치기는 복사다:
//! 쓰던 폴더의 원본은 지우지 않고, 저장소 폴더의 것은 어느 것도 덮어쓰지 않는다.

use crate::attachments;
use crate::vault::{WELCOME_TEXT, note_stem, numbered_name, same_name_key};
use std::collections::HashSet;
use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const WELCOME_NAME: &str = "시작하기.md";
/// 설정 폴더. 숨김 항목이지만 저장소에 없을 때만 통째로 가져온다.
const SETTINGS_DIR: &str = ".mindleaf";

/// 이번 합치기로 저장소 폴더에 새로 생긴 것. `files`는 저장소 폴더 기준 상대 경로(`/` 구분)로 커밋에 담는다.
#[derive(Debug, Default)]
pub struct Copied {
    pub files: Vec<String>,
    /// 새로 만든 파일과 폴더(만든 순서). 되돌릴 때 거꾸로 지운다.
    created: Vec<Made>,
}

/// 합치기가 만든 것 하나.
#[derive(Debug)]
enum Made {
    Dir(PathBuf),
    /// 복사한 파일. `complete`면 다 썼다(되돌릴 때 원본과 내용이 같을 때만 지운다).
    File { path: PathBuf, from: PathBuf, complete: bool },
}

/// 합치기가 실패했고 되돌리기까지 실패했다: 저장소 폴더가 합치기 전과 같다고 볼 수 없다(그대로 다시 시도하지 않는다).
#[derive(Debug)]
pub struct UndoFailed;

impl fmt::Display for UndoFailed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("합치기를 되돌리지 못했다")
    }
}

impl std::error::Error for UndoFailed {}

impl UndoFailed {
    pub fn error() -> io::Error {
        io::Error::other(UndoFailed)
    }

    /// 이 오류가 되돌리기 실패인지.
    pub fn is(e: &io::Error) -> bool {
        e.get_ref().is_some_and(|inner| inner.is::<UndoFailed>())
    }
}

/// 노트 폴더에 보이는 노트 수(목록과 같은 규칙: 숨김 항목·링크·`.md`가 아닌 파일은 세지 않는다).
/// 앱이 넣은 그대로의 `시작하기`는 세지 않는다(복사에서 빼는 것과 같은 판정). 노트 폴더 자체가 없으면 0이고,
/// 그 안을 읽다가 실패하면 오류다.
pub fn count_notes(root: &Path) -> io::Result<usize> {
    fn count(dir: &Path, top: bool) -> io::Result<usize> {
        let mut n = 0;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else { continue };
            if name.starts_with('.') {
                continue;
            }
            let file_type = entry.file_type()?;
            if file_type.is_dir() {
                n += count(&entry.path(), false)?;
            } else if file_type.is_file() && note_stem(&name).is_some() && !(top && is_untouched_welcome(&name, &entry.path())?) {
                n += 1;
            }
        }
        Ok(n)
    }
    match fs::symlink_metadata(root) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e),
        Ok(_) => count(root, true),
    }
}

/// 노트 폴더 맨 위의 앱이 넣은 그대로(이름은 NFC·대소문자 무시, 내용은 처음 그대로)의 `시작하기.md`인지.
/// 읽지 못하면 '다른 내용'으로 보지 않고 오류다(노트 수와 합치기 갈래가 읽지 못한 것으로 바뀌지 않게).
fn is_untouched_welcome(name: &str, path: &Path) -> io::Result<bool> {
    if same_name_key(name) != same_name_key(WELCOME_NAME) || !fs::symlink_metadata(path)?.is_file() {
        return Ok(false);
    }
    Ok(fs::read(path)? == WELCOME_TEXT.as_bytes())
}

/**
 * 쓰던 노트 폴더(`src`)의 보이는 폴더와 그 안의 파일 전부(`.md`가 아닌 파일 포함)를 저장소 폴더(`dst`)의 같은 자리에 복사한다.
 * - 폴더는 같은 이름(NFC·대소문자 무시)이면 합친다. 같은 이름의 파일이 내용까지 같으면 하나만 둔다. 다르면 가져오는 쪽에
 *   번호를 붙인다(`장보기 2.md`). 저장소 폴더의 것은 덮어쓰지 않는다.
 * - `tracked`(저장소 폴더 기준 `/` 경로)는 디스크에 없어도 저장소가 아는 파일이다(`main`에 있지만 작업 폴더에서 지운 것, 인덱스에만 있는 것).
 *   그 이름과 그 위 폴더 이름도 쓰인 이름으로 보고 피한다: 커밋이 그 자리를 바꾸지 않는다.
 * - `.`으로 시작하는 것(휴지통, `.git`)과 링크는 가져오지 않는다. 설정 폴더 `.mindleaf`만 저장소에 없을 때 통째로 가져온다.
 *   맨 위의 그림 폴더 `.attachments`는 보이는 폴더와 같은 규칙으로 가져온다(노트의 그림이 깨지지 않게, S010).
 * - 처음 그대로의 `시작하기.md`는 가져오지 않는다.
 * - 도중에 실패하면 이번에 만든 것을 지우고 오류를 돌려준다(저장소 폴더의 원래 파일은 그대로). 지우기까지 실패하면 `UndoFailed`.
 *   두 폴더가 같으면 아무것도 하지 않는다.
 */
pub fn copy_into(src: &Path, dst: &Path, tracked: &[String]) -> io::Result<Copied> {
    let mut ctx = Ctx { copied: Copied::default(), tracked_files: HashSet::new(), tracked_dirs: HashSet::new() };
    if fs::canonicalize(src)? == fs::canonicalize(dst)? {
        return Ok(ctx.copied);
    }
    for path in tracked {
        let parts: Vec<String> = path.split('/').map(same_name_key).collect();
        let mut dir = String::new();
        for (i, key) in parts.iter().enumerate() {
            let set = if i + 1 == parts.len() { &mut ctx.tracked_files } else { &mut ctx.tracked_dirs };
            set.insert((dir.clone(), key.clone()));
            dir = if dir.is_empty() { key.clone() } else { format!("{dir}/{key}") };
        }
    }
    match ctx.copy_root(src, dst) {
        Ok(()) => Ok(ctx.copied),
        Err(e) => match undo(&ctx.copied) {
            Ok(()) => Err(e),
            Err(_) => Err(UndoFailed::error()),
        },
    }
}

/// 이번 합치기로 만든 것을 지운다(만든 반대 순서로). 그사이 누가 넣은 것이 있는 폴더는 남는다.
/// 다 쓴 파일은 아직 복사한 내용 그대로일 때만 지운다: 그사이 고쳐졌으면 남기고 오류다. 만든 파일을 지우지 못해도(이미 없는 것은 빼고) 오류다.
pub fn undo(copied: &Copied) -> io::Result<()> {
    let mut failed = None;
    for made in copied.created.iter().rev() {
        let removed = match made {
            Made::Dir(path) => match fs::remove_dir(path) {
                Err(e) if e.kind() == io::ErrorKind::DirectoryNotEmpty => Ok(()),
                other => other,
            },
            Made::File { path, complete: false, .. } => fs::remove_file(path),
            Made::File { path, from, complete: true } => match same_content(from, path) {
                Ok(true) => fs::remove_file(path),
                Ok(false) => Err(io::Error::other("합친 뒤 고쳐진 파일은 지우지 않는다")),
                Err(e) => Err(e),
            },
        };
        if let Err(e) = removed {
            if e.kind() != io::ErrorKind::NotFound {
                failed.get_or_insert(e);
            }
        }
    }
    failed.map_or(Ok(()), Err)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Dir,
    File,
}

struct Ctx {
    copied: Copied,
    /// 저장소가 아는 파일과 폴더(그 아래 파일이 있는 것): (NFC·소문자로 맞춘 폴더 경로, 이름).
    tracked_files: HashSet<(String, String)>,
    tracked_dirs: HashSet<(String, String)>,
}

impl Ctx {
    fn copy_root(&mut self, src: &Path, dst: &Path) -> io::Result<()> {
        for (name, path, kind) in visible_entries(src, true)? {
            if is_untouched_welcome(&name, &path)? {
                continue;
            }
            if name == SETTINGS_DIR {
                if kind == Kind::Dir && self.find_same_name(dst, &name)?.is_none() && !self.is_tracked("", &name) {
                    let to = dst.join(&name);
                    fs::create_dir(&to)?;
                    self.copied.created.push(Made::Dir(to.clone()));
                    self.copy_all(&path, &to, &name)?;
                }
                continue;
            }
            if name == attachments::DIR && kind != Kind::Dir {
                continue;
            }
            self.copy_entry(&path, dst, "", &name, kind)?;
        }
        Ok(())
    }

    /// `src`(폴더나 파일)를 `dst_dir`에 넣는다. `rel`은 `dst_dir`의 저장소 폴더 기준 경로다.
    fn copy_entry(&mut self, src: &Path, dst_dir: &Path, rel: &str, name: &str, kind: Kind) -> io::Result<()> {
        let existing = self.find_same_name(dst_dir, name)?;
        let existing_meta = existing.as_ref().map(|n| fs::symlink_metadata(dst_dir.join(n))).transpose()?;
        let tracked = self.is_tracked(rel, name);
        let tracked_file = self.tracked_files.contains(&self.key(rel, name));
        match kind {
            Kind::Dir => {
                let into = match (&existing, &existing_meta) {
                    // 같은 이름의 폴더면 그 안에 합친다(이름은 저장소 쪽 그대로). 그 안의 이름도 하나씩 다시 본다.
                    // 저장소가 그 이름을 파일로 알면(작업 폴더에서 지우고 폴더를 둠) 합치지 않는다: 커밋이 그 파일을 폴더로 바꾸게 된다.
                    (Some(found), Some(meta)) if meta.is_dir() && !tracked_file => found.to_string_lossy().into_owned(),
                    (None, _) if !tracked => self.create_dir(dst_dir, name)?,
                    _ => self.create_numbered_dir(dst_dir, rel, name)?,
                };
                let to = dst_dir.join(&into);
                let rel = join_rel(rel, &into);
                for (child, path, kind) in visible_entries(src, false)? {
                    self.copy_entry(&path, &to, &rel, &child, kind)?;
                }
                Ok(())
            }
            Kind::File => {
                let target = match (&existing, &existing_meta) {
                    (None, _) if !tracked => name.to_string(),
                    (Some(found), Some(meta)) if meta.is_file() && !self.tracked_dirs.contains(&self.key(rel, name)) && same_content(src, &dst_dir.join(found))? => {
                        return Ok(());
                    }
                    _ => self.free_numbered_name(dst_dir, rel, name)?,
                };
                match self.copy_file(src, &dst_dir.join(&target)) {
                    // 비교한 뒤 그 이름이 생겼으면 다음 번호로.
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                        let target = self.free_numbered_name(dst_dir, rel, name)?;
                        self.copy_file(src, &dst_dir.join(&target))?;
                        self.copied.files.push(join_rel(rel, &target));
                    }
                    Err(e) => return Err(e),
                    Ok(()) => self.copied.files.push(join_rel(rel, &target)),
                }
                Ok(())
            }
        }
    }

    /// `.mindleaf`처럼 통째로 가져오는 폴더: 안의 것(숨김 포함, 링크 제외)을 모두 새로 만든다.
    fn copy_all(&mut self, src: &Path, dst: &Path, rel: &str) -> io::Result<()> {
        let mut entries: Vec<_> = fs::read_dir(src)?.collect::<io::Result<_>>()?;
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name();
            let Some(text) = name.to_str() else { continue };
            let file_type = entry.file_type()?;
            let to = dst.join(&name);
            if file_type.is_dir() {
                fs::create_dir(&to)?;
                self.copied.created.push(Made::Dir(to.clone()));
                self.copy_all(&entry.path(), &to, &join_rel(rel, text))?;
            } else if file_type.is_file() {
                self.copy_file(&entry.path(), &to)?;
                self.copied.files.push(join_rel(rel, text));
            }
        }
        Ok(())
    }

    /// 새 파일로만 복사한다(있으면 `AlreadyExists`). 도중에 실패하면 반쯤 쓴 파일은 되돌리기가 지운다.
    fn copy_file(&mut self, src: &Path, dst: &Path) -> io::Result<()> {
        let mut from = fs::File::open(src)?;
        let mut to = fs::OpenOptions::new().write(true).create_new(true).open(dst)?;
        self.copied.created.push(Made::File { path: dst.to_path_buf(), from: src.to_path_buf(), complete: false });
        io::copy(&mut from, &mut to)?;
        to.sync_all()?;
        if let Some(Made::File { complete, .. }) = self.copied.created.last_mut() {
            *complete = true;
        }
        Ok(())
    }

    fn create_dir(&mut self, dir: &Path, name: &str) -> io::Result<String> {
        let to = dir.join(name);
        fs::create_dir(&to)?;
        self.copied.created.push(Made::Dir(to));
        Ok(name.to_string())
    }

    fn create_numbered_dir(&mut self, dir: &Path, rel: &str, name: &str) -> io::Result<String> {
        for n in 2..=9999 {
            let candidate = numbered_name(name, n, "");
            if self.find_same_name(dir, &candidate)?.is_some() || self.is_tracked(rel, &candidate) {
                continue;
            }
            match self.create_dir(dir, &candidate) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                result => return result,
            }
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "번호 붙인 이름이 모두 쓰였다"))
    }

    /// 확장자 앞에 번호를 붙인 이름 가운데 디스크에도 저장소에도 없는 것(`장보기 2.md`, `그림 2.png`).
    fn free_numbered_name(&self, dir: &Path, rel: &str, name: &str) -> io::Result<String> {
        let (stem, ext) = match name.rfind('.') {
            Some(i) if i > 0 => name.split_at(i),
            _ => (name, ""),
        };
        for n in 2..=9999 {
            let candidate = numbered_name(stem, n, ext);
            if self.find_same_name(dir, &candidate)?.is_none() && !self.is_tracked(rel, &candidate) {
                return Ok(candidate);
            }
        }
        Err(io::Error::new(io::ErrorKind::AlreadyExists, "번호 붙인 이름이 모두 쓰였다"))
    }

    /// `dir`에서 `name`과 같은 이름(NFC·대소문자 무시, 숨김 포함)의 항목의 실제 이름.
    fn find_same_name(&self, dir: &Path, name: &str) -> io::Result<Option<OsString>> {
        let key = same_name_key(name);
        for entry in fs::read_dir(dir)? {
            let entry_name = entry?.file_name();
            if same_name_key(&entry_name.to_string_lossy()) == key {
                return Ok(Some(entry_name));
            }
        }
        Ok(None)
    }

    /// 저장소(`main`의 트리나 인덱스)가 `rel` 폴더의 `name`을 아는지(파일이든, 그 아래 파일이 있는 폴더든).
    fn is_tracked(&self, rel: &str, name: &str) -> bool {
        let key = self.key(rel, name);
        self.tracked_files.contains(&key) || self.tracked_dirs.contains(&key)
    }

    fn key(&self, rel: &str, name: &str) -> (String, String) {
        let dir = rel.split('/').filter(|p| !p.is_empty()).map(same_name_key).collect::<Vec<_>>().join("/");
        (dir, same_name_key(name))
    }
}

/// 폴더 안의 폴더와 보통 파일을 이름 순으로. 링크와 이름이 글자가 아닌 것은 뺀다. `top`(노트 폴더 맨 위)이면 `.mindleaf`와 `.attachments`도 넣는다.
fn visible_entries(dir: &Path, top: bool) -> io::Result<Vec<(String, PathBuf, Kind)>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else { continue };
        if name.starts_with('.') && !(top && (name == SETTINGS_DIR || name == attachments::DIR)) {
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

        let copied = copy_into(&local, &repo, &[]).unwrap();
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

        let mut files = copy_into(&local, &repo, &[]).unwrap().files;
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
        assert_eq!(copy_into(&local, &repo, &[]).unwrap().files, ["자료 2/a.md"]);
        assert_eq!(fs::read(repo.join("자료")).unwrap(), b"file");
    }

    #[test]
    fn hidden_things_stay_and_settings_come_only_when_the_repository_has_none() {
        let t = TempDir::new();
        t.file("local/.trash/지운 노트.md", b"x");
        t.file("local/.git/config", b"[core]");
        t.file("local/.mindleaf/settings.json", b"{\"theme\":\"dark\"}");
        t.file("local/.mindleaf/themes/종이.json", b"{}");
        t.file("local/노트.md", b"n");
        t.dir("repo");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let mut files = copy_into(&local, &repo, &[]).unwrap().files;
        files.sort();
        assert_eq!(files, [".mindleaf/settings.json", ".mindleaf/themes/종이.json", "노트.md"]);
        assert!(!repo.join(".trash").exists() && !repo.join(".git").exists());

        // 저장소에 설정이 있으면 그쪽을 그대로 쓴다.
        let t2 = TempDir::new();
        t2.file("local/.mindleaf/settings.json", b"{\"theme\":\"dark\"}");
        t2.file("repo/.mindleaf/settings.json", b"{\"theme\":\"light\"}");
        let (local, repo) = (t2.path().join("local"), t2.path().join("repo"));
        assert!(copy_into(&local, &repo, &[]).unwrap().files.is_empty());
        assert_eq!(read(repo.join(".mindleaf/settings.json")), "{\"theme\":\"light\"}");
    }

    #[test]
    fn pictures_come_along_with_the_same_rules_as_notes() {
        let t = TempDir::new();
        t.file("local/노트.md", b"![](/.attachments/a.png)");
        t.file("local/.attachments/a.png", b"a");
        t.file("local/.attachments/같음.png", b"same");
        t.file("local/.attachments/다름.png", b"local");
        t.file("local/.attachments/.숨김", b"h");
        t.file("repo/.attachments/같음.png", b"same");
        t.file("repo/.attachments/다름.png", b"repo");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));

        let copied = copy_into(&local, &repo, &[]).unwrap();
        let mut files = copied.files.clone();
        files.sort();
        assert_eq!(files, [".attachments/a.png", ".attachments/다름 2.png", "노트.md"]);
        assert_eq!(read(repo.join(".attachments/다름.png")), "repo");
        assert_eq!(read(repo.join(".attachments/다름 2.png")), "local");
        assert!(!repo.join(".attachments/.숨김").exists());

        // 합치기가 실패해 되돌리면 그림도 지워지고 저장소에 있던 것은 남는다.
        undo(&copied).unwrap();
        let mut left: Vec<_> = fs::read_dir(repo.join(".attachments")).unwrap().map(|e| e.unwrap().file_name()).collect();
        left.sort();
        assert_eq!(left, ["같음.png", "다름.png"]);

        // 저장소에 그림 폴더가 없으면 새로 만들고, 되돌리면 그 폴더도 지운다.
        let t2 = TempDir::new();
        t2.file("local/노트.md", b"n");
        t2.file("local/.attachments/a.png", b"a");
        t2.dir("repo");
        let (local, repo) = (t2.path().join("local"), t2.path().join("repo"));
        let copied = copy_into(&local, &repo, &[]).unwrap();
        assert_eq!(read(repo.join(".attachments/a.png")), "a");
        undo(&copied).unwrap();
        assert!(!repo.join(".attachments").exists());

        // 그림만 있고 노트가 없으면 합칠 노트가 없다.
        let t3 = TempDir::new();
        t3.file("local/.attachments/a.png", b"a");
        assert_eq!(count_notes(&t3.path().join("local")).unwrap(), 0);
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
        let mut files = copy_into(&local, &repo, &[]).unwrap().files;
        files.sort();
        assert_eq!(files, ["개발/git.md", "메모.txt", "읽을 것.md"]);
        assert_eq!(read(repo.join("시작하기.md")), "내가 고친 시작하기");

        // 대소문자만 다른 처음 그대로의 `시작하기`도 세지 않는다(복사에서 빼는 것과 같다).
        let t2 = TempDir::new();
        t2.file("local/시작하기.MD", WELCOME_TEXT.as_bytes());
        t2.file("local/하위/시작하기.md", WELCOME_TEXT.as_bytes());
        assert_eq!(count_notes(&t2.path().join("local")).unwrap(), 1);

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

        let failed = copy_into(&local, &repo, &[]);
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(failed.is_err());
        let left: Vec<_> = fs::read_dir(&repo).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["원래.md"]);

        // 끝난 합치기도 되돌릴 수 있다. 합친 뒤 고쳐진 파일은 남기고 오류다.
        let copied = copy_into(&local, &repo, &[]).unwrap();
        fs::write(repo.join("a.md"), "고쳤다").unwrap();
        assert!(undo(&copied).is_err());
        assert_eq!(fs::read_to_string(repo.join("a.md")).unwrap(), "고쳤다");
        fs::remove_file(repo.join("a.md")).unwrap();
        let copied = copy_into(&local, &repo, &[]).unwrap();
        undo(&copied).unwrap();
        let left: Vec<_> = fs::read_dir(&repo).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left, ["원래.md"]);
    }

    #[test]
    fn names_the_repository_knows_but_the_folder_lacks_are_not_taken_over() {
        let t = TempDir::new();
        t.file("local/메모.md", b"local");
        t.file("local/자료/a.md", b"a");
        t.file("local/일상/장보기.md", b"local");
        t.dir("repo/일상");
        let (local, repo) = (t.path().join("local"), t.path().join("repo"));
        // `메모.md`는 main에 있지만 작업 폴더에서 지웠고, `자료`는 그 아래 파일이 인덱스에만 있고, `일상/장보기.md`도 인덱스에만 있다.
        let tracked = ["메모.md".to_string(), "자료/b.md".to_string(), "일상/장보기.md".to_string()];

        let mut files = copy_into(&local, &repo, &tracked).unwrap().files;
        files.sort();
        assert_eq!(files, ["메모 2.md", "일상/장보기 2.md", "자료 2/a.md"]);
        assert!(!repo.join("메모.md").exists() && !repo.join("자료").exists());

        // 저장소가 파일로 아는 이름의 폴더가 작업 폴더에 있으면 그 폴더에 합치지 않는다.
        let t2 = TempDir::new();
        t2.file("local/자료/새.md", b"n");
        t2.file("repo/자료/있던.md", b"o");
        let (local, repo) = (t2.path().join("local"), t2.path().join("repo"));
        assert_eq!(copy_into(&local, &repo, &["자료".to_string()]).unwrap().files, ["자료 2/새.md"]);
    }

    #[test]
    fn the_same_folder_is_left_alone() {
        let t = TempDir::new();
        t.file("notes/a.md", b"a");
        let notes = t.path().join("notes");
        assert!(copy_into(&notes, &notes, &[]).unwrap().created.is_empty());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 1);
    }
}
