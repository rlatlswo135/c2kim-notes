//! 노트 보관 폴더의 파일 읽기·쓰기. 화면은 이 결과만 받는다.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use unicode_normalization::UnicodeNormalization;

const WELCOME_NAME: &str = "시작하기.md";
pub(crate) const WELCOME_TEXT: &str = "# 시작하기\n\n\
Mindleaf에 오신 것을 환영합니다.\n\n\
- 왼쪽 목록에서 노트를 고르면 바로 편집할 수 있습니다.\n\
- 입력을 멈추면 1초 뒤 자동으로 저장됩니다. 저장 버튼은 없습니다.\n\
- `새 노트`(⌘N, Windows는 Ctrl+N)로 노트를 만듭니다.\n\
- 커서가 있는 줄은 마크다운 원문이, 그 밖의 줄은 꾸며진 모습이 보입니다.\n\n\
노트는 문서 폴더의 `Mindleaf`에 마크다운 파일로 남습니다.\n";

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
pub(crate) fn sort_key(name: &str) -> (String, String) {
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
    // 섞인 파일은 더 많은 쪽을 새 줄의 줄바꿈으로 쓴다(write_note가 기존 줄은 그대로 되돌린다).
    let crlf_count = text.matches("\r\n").count();
    let crlf = crlf_count > 0 && crlf_count >= text.matches('\n').count() - crlf_count;
    Ok(NoteFile { content: text.replace("\r\n", "\n"), format: FileFormat { crlf, bom } })
}

/// 입력한 글자 그대로 쓰고 BOM과 줄바꿈만 원래대로 되돌린다.
/// 줄바꿈은 디스크에 있는 지금 파일과 줄을 맞춰, 편집하지 않은 줄은 그 줄의 줄바꿈(LF/CRLF)을 그대로 둔다.
/// 새 내용을 같은 폴더의 임시 파일에 다 쓴 뒤 바꿔 넣어, 쓰다가 실패해도 이전 파일이 남는다.
pub fn write_note(root: &Path, rel: &str, content: &str, format: FileFormat) -> io::Result<()> {
    let path = resolve_note(root, rel)?;
    let existing = fs::metadata(&path).ok();
    if existing.as_ref().is_some_and(|m| m.permissions().readonly()) {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "읽기 전용 파일"));
    }
    let on_disk = fs::read(&path).ok().and_then(|b| String::from_utf8(b).ok());
    let old_body = on_disk.as_deref().map(|t| t.strip_prefix(BOM).unwrap_or(t));
    let mut text = String::with_capacity(content.len() * 2 + BOM.len());
    if format.bom {
        text.push_str(BOM);
    }
    text.push_str(&restore_line_endings(content, old_body, if format.crlf { "\r\n" } else { "\n" }));
    replace_file(&path, text.as_bytes(), existing.map(|m| m.permissions()))
}

/// LF 본문의 줄마다 줄바꿈을 정한다. 이전 파일과 내용이 같은 줄(공통 부분열)은 그 줄의 줄바꿈,
/// 같은 줄 사이에서 바뀐 줄은 같은 틈의 같은 자리에 있던 이전 줄의 줄바꿈, 새로 늘어난 줄은 `default`.
fn restore_line_endings(content: &str, old: Option<&str>, default: &str) -> String {
    let new_lines: Vec<&str> = content.split('\n').collect();
    let old_lines: Vec<(&str, &str)> = old.map(split_with_endings).unwrap_or_default();
    let mut endings: Vec<Option<&str>> = vec![None; new_lines.len()];
    let mut next = (0, 0);
    let anchors = matching_lines(&new_lines, &old_lines);
    for &(i, j) in anchors.iter().chain([(new_lines.len(), old_lines.len())].iter()) {
        for k in 0..(i - next.0).min(j - next.1) {
            endings[next.0 + k] = Some(old_lines[next.1 + k].1);
        }
        if i < new_lines.len() {
            endings[i] = Some(old_lines[j].1);
        }
        next = (i + 1, j + 1);
    }
    let mut out = String::with_capacity(content.len() * 2);
    for (i, line) in new_lines.iter().enumerate() {
        out.push_str(line);
        if i + 1 < new_lines.len() {
            out.push_str(endings[i].filter(|e| !e.is_empty()).unwrap_or(default));
        }
    }
    out
}

/// 가운데 구간에서 이만큼 넘게 다른 줄(넣고 지운 줄의 합)이 있으면 내용으로 맞추지 않고 자리로만 맞춘다.
/// 자동 저장은 1초마다 쓰므로 한 번에 바뀌는 줄은 보통 몇 줄이다. 메모리는 대략 이 값의 제곱에 비례한다.
const MAX_EDIT_DISTANCE: usize = 1000;

/// 새 줄과 이전 줄 가운데 내용이 같은 쌍(i, j)을 순서대로. 앞뒤 공통 부분은 바로, 가운데는 최소 편집(Myers)으로.
fn matching_lines(new: &[&str], old: &[(&str, &str)]) -> Vec<(usize, usize)> {
    let (n, o) = (new.len(), old.len());
    let prefix = new.iter().zip(old).take_while(|(a, b)| **a == b.0).count();
    let suffix = new[prefix..]
        .iter()
        .rev()
        .zip(old[prefix..].iter().rev())
        .take_while(|(a, b)| **a == b.0)
        .count();
    let mut pairs: Vec<(usize, usize)> = (0..prefix).map(|k| (k, k)).collect();
    let a = &new[prefix..n - suffix];
    let b: Vec<&str> = old[prefix..o - suffix].iter().map(|l| l.0).collect();
    if let Some(middle) = myers_matches(a, &b, MAX_EDIT_DISTANCE) {
        pairs.extend(middle.into_iter().map(|(i, j)| (prefix + i, prefix + j)));
    }
    pairs.extend((0..suffix).map(|k| (n - suffix + k, o - suffix + k)));
    pairs
}

/// Myers 차이 알고리즘으로 같은 줄의 쌍을 찾는다. 편집 거리가 `max_d`를 넘으면 None.
fn myers_matches(a: &[&str], b: &[&str], max_d: usize) -> Option<Vec<(usize, usize)>> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let limit = max_d.min(a.len() + b.len()) as isize;
    let offset = limit + 1;
    let at = |k: isize| (k + offset) as usize;
    let mut v = vec![0isize; (2 * limit + 3) as usize];
    // trace[d] = d번째 단계를 시작할 때의 v
    let mut trace: Vec<Vec<isize>> = Vec::new();
    for d in 0..=limit {
        trace.push(v.clone());
        for k in (-d..=d).step_by(2) {
            let mut x = if k == -d || (k != d && v[at(k - 1)] < v[at(k + 1)]) { v[at(k + 1)] } else { v[at(k - 1)] + 1 };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[at(k)] = x;
            if x >= n && y >= m {
                return Some(backtrack(&trace, n, m, d, at));
            }
        }
    }
    None
}

fn backtrack(trace: &[Vec<isize>], n: isize, m: isize, d_end: isize, at: impl Fn(isize) -> usize) -> Vec<(usize, usize)> {
    let mut pairs = Vec::new();
    let (mut x, mut y) = (n, m);
    for d in (0..=d_end).rev() {
        let v = &trace[d as usize];
        let k = x - y;
        let (prev_x, prev_y) = if d == 0 {
            (0, 0)
        } else {
            let prev_k = if k == -d || (k != d && v[at(k - 1)] < v[at(k + 1)]) { k + 1 } else { k - 1 };
            (v[at(prev_k)], v[at(prev_k)] - prev_k)
        };
        while x > prev_x && y > prev_y {
            x -= 1;
            y -= 1;
            pairs.push((x as usize, y as usize));
        }
        x = prev_x;
        y = prev_y;
    }
    pairs.reverse();
    pairs
}

/// 줄과 그 뒤 줄바꿈(`\r\n`, `\n`, 마지막 줄은 빈 문자열).
fn split_with_endings(text: &str) -> Vec<(&str, &str)> {
    let mut lines = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find('\n') {
        let (line, ending) = match rest[..i].strip_suffix('\r') {
            Some(line) => (line, &rest[i - 1..=i]),
            None => (&rest[..i], &rest[i..=i]),
        };
        lines.push((line, ending));
        rest = &rest[i + 1..];
    }
    lines.push((rest, ""));
    lines
}

/// 같은 폴더에 이번 저장만의 숨김 임시 파일을 새로 만들어 다 쓰고 디스크에 내린 뒤 이름을 바꿔 넣는다.
/// 임시 파일은 다른 사용자가 읽을 수 없게 만들고, 바꿔 넣기 직전에 기존 파일의 권한을 입힌다.
/// 실패하면 이번에 만든 임시 파일만 지운다.
pub(crate) fn replace_file(path: &Path, bytes: &[u8], permissions: Option<fs::Permissions>) -> io::Result<()> {
    let (tmp, mut file) = create_temp_beside(path)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        if let Some(permissions) = permissions {
            fs::set_permissions(&tmp, permissions)?;
        }
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

pub(crate) fn create_temp_beside(path: &Path) -> io::Result<(PathBuf, fs::File)> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    loop {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        // 원본 이름을 넣지 않는다: 긴 노트 이름에 덧붙이면 파일 이름 길이 제한(255바이트)을 넘는다.
        let tmp = path.with_file_name(format!(".mindleaf-saving-{}-{n}", std::process::id()));
        match options.open(&tmp) {
            Ok(file) => return Ok((tmp, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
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

const NEW_FOLDER_NAME: &str = "새 폴더";

/// `dir`에 빈 폴더를 만들고 그 경로를 돌려준다. 이미 있는 이름은 건너뛴다(`새 폴더 2` …).
pub fn create_folder(root: &Path, dir: &str) -> io::Result<String> {
    let dir_path = resolve(root, dir, false)?;
    for n in 1..=9999 {
        let name = if n == 1 { NEW_FOLDER_NAME.to_string() } else { format!("{NEW_FOLDER_NAME} {n}") };
        if name_taken(&dir_path, &name, None)? {
            continue;
        }
        match fs::create_dir(dir_path.join(&name)) {
            Ok(()) => return Ok(join_rel(dir, &name)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "새 폴더 이름이 모두 쓰였다"))
}

/// 노트·폴더의 이름을 바꾸고 새 경로를 돌려준다. 노트는 `new_name`에 원래 확장자를 붙인다.
/// 같은 폴더에 같은 이름(NFC·대소문자 무시, 자기 자신 제외)이 있으면 `AlreadyExists`이고 아무것도 바꾸지 않는다.
pub fn rename_entry(root: &Path, rel: &str, new_name: &str) -> io::Result<String> {
    let (src, file_name) = resolve_entry(root, rel)?;
    if !valid_name(new_name) {
        return Err(invalid_name());
    }
    let new_file_name = if src.is_dir() {
        new_name.to_string()
    } else {
        // resolve_entry가 노트만 통과시키므로 확장자가 있다.
        let ext = file_name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("md");
        format!("{new_name}.{ext}")
    };
    let parent = parent_rel(rel);
    if new_file_name == file_name {
        return Ok(rel.to_string());
    }
    let dir_path = src.parent().unwrap_or(root);
    if name_taken(dir_path, &new_file_name, Some(&file_name))? {
        return Err(already_exists());
    }
    rename_no_replace(&src, &dir_path.join(&new_file_name))?;
    Ok(join_rel(parent, &new_file_name))
}

/// 노트·폴더를 `dest_dir`(최상위는 빈 문자열)로 옮기고 새 경로를 돌려준다.
/// 대상에 같은 이름이 있으면 `AlreadyExists`, 지금 든 폴더나 폴더 자신·그 아래로는 `InvalidInput`이다. 덮어쓰지 않는다.
pub fn move_entry(root: &Path, rel: &str, dest_dir: &str) -> io::Result<String> {
    let (src, file_name) = resolve_entry(root, rel)?;
    let dest = resolve(root, dest_dir, false)?;
    let dest_real = fs::canonicalize(&dest)?;
    if !dest_real.is_dir()
        || dest_real == fs::canonicalize(src.parent().unwrap_or(root))?
        || dest_real.starts_with(fs::canonicalize(&src)?)
    {
        return Err(invalid_path());
    }
    if name_taken(&dest, &file_name, None)? {
        return Err(already_exists());
    }
    rename_no_replace(&src, &dest.join(&file_name))?;
    Ok(join_rel(dest_dir, &file_name))
}

/// 휴지통: 보관 폴더 맨 위의 `.trash`. `.`으로 시작해 목록·이름 바꾸기·이동 어디에도 보이거나 닿지 않으므로
/// 휴지통 안은 아래의 휴지통 함수만 다룬다. 휴지통 항목의 경로는 `.trash` 기준이다.
const TRASH_DIR: &str = ".trash";

/// 휴지통 폴더. 아직 없으면 None. 폴더가 아니거나 링크면 오류다(그 안을 옮기거나 지우지 않는다).
fn trash_dir(root: &Path) -> io::Result<Option<PathBuf>> {
    let path = root.join(TRASH_DIR);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() => Ok(Some(path)),
        Ok(_) => Err(io::Error::other("휴지통이 폴더가 아니거나 링크다")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// 휴지통 바로 아래 항목(`name`은 `.`으로 시작하지 않는 한 조각)의 실제 경로. 그 밖의 경로는 거절한다.
fn trash_item(root: &Path, name: &str) -> io::Result<PathBuf> {
    check_trash_name(name)?;
    let dir = trash_dir(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let path = dir.join(name);
    fs::symlink_metadata(&path)?;
    Ok(path)
}

/// 휴지통의 항목: 목록과 같은 규칙(숨김·`.md`가 아닌 파일·링크는 빠진다). 경로는 `.trash` 기준이다. 휴지통이 없으면 빈 목록.
pub fn list_trash(root: &Path) -> io::Result<Vec<TreeNode>> {
    match trash_dir(root)? {
        Some(dir) => read_dir_sorted(&dir, ""),
        None => Ok(Vec::new()),
    }
}

/// 목록의 노트·폴더를 원래 폴더 구조 없이 휴지통 바로 아래로 옮기고, 휴지통 안의 이름을 돌려준다.
/// 휴지통은 처음 지울 때 만든다. 같은 이름(NFC·대소문자 무시, 숨김 포함)이 있으면 `메모 2`·`메모 2.md` …로 번호를 붙이고 덮어쓰지 않는다.
pub fn trash_entry(root: &Path, rel: &str) -> io::Result<String> {
    let (src, file_name) = resolve_entry(root, rel)?;
    let dir = match trash_dir(root)? {
        Some(dir) => dir,
        None => {
            match fs::create_dir(root.join(TRASH_DIR)) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                _ => {}
            }
            trash_dir(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?
        }
    };
    // 노트는 확장자 앞에 번호를 붙인다(resolve_entry가 노트만 통과시키므로 확장자가 있다).
    let (stem, ext) = match file_name.rsplit_once('.') {
        Some((stem, ext)) if !src.is_dir() => (stem, format!(".{ext}")),
        _ => (file_name.as_str(), String::new()),
    };
    for n in 1..=9999 {
        let name = if n == 1 { file_name.clone() } else { numbered_name(stem, n, &ext) };
        if name_taken(&dir, &name, None)? {
            continue;
        }
        match rename_no_replace(&src, &dir.join(&name)) {
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(already_exists())
}

/// 파일 이름 길이 제한(바이트). macOS·Linux의 한 경로 조각 한도.
const NAME_MAX: usize = 255;

/// 번호 붙인 이름 `{stem} {n}{ext}`. 길이 제한을 넘으면 `stem`을 글자 경계에서 줄여 번호와 확장자 자리를 남긴다.
pub(crate) fn numbered_name(stem: &str, n: u32, ext: &str) -> String {
    let suffix = format!(" {n}{ext}");
    let mut end = stem.len().min(NAME_MAX.saturating_sub(suffix.len()));
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &stem[..end])
}

/// 휴지통 바로 아래 항목(`name`)을 `dest_dir`(최상위는 빈 문자열)로 되살리고 새 경로를 돌려준다.
/// 대상에 같은 이름이 있으면 `AlreadyExists`이고 휴지통에 그대로 둔다. 덮어쓰지 않는다.
pub fn restore_entry(root: &Path, name: &str, dest_dir: &str) -> io::Result<String> {
    let src = trash_item(root, name)?;
    let meta = fs::symlink_metadata(&src)?;
    if !(meta.is_dir() || (meta.is_file() && note_stem(name).is_some())) {
        return Err(invalid_path());
    }
    let dest = resolve(root, dest_dir, false)?;
    if !dest.is_dir() {
        return Err(invalid_path());
    }
    if name_taken(&dest, name, None)? {
        return Err(already_exists());
    }
    rename_no_replace(&src, &dest.join(name))?;
    Ok(join_rel(dest_dir, name))
}

/// 휴지통 바로 아래 항목 하나를 영구히 지운다. 폴더는 안의 것과 함께, 링크는 따라가지 않고 링크만 지운다.
pub fn purge_entry(root: &Path, name: &str) -> io::Result<()> {
    check_trash_name(name)?;
    let trash = TrashDir::open(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    trash.remove(std::ffi::OsStr::new(name))
}

/// 휴지통 안을 모두 지운다(숨김 파일·노트가 아닌 파일까지). `.trash` 폴더는 남긴다.
/// 하나를 지우지 못해도 나머지는 지우고 첫 오류를 돌려준다. 남은 것은 휴지통에 그대로 보인다.
pub fn empty_trash(root: &Path) -> io::Result<()> {
    let Some(trash) = TrashDir::open(root)? else { return Ok(()) };
    // 이름을 다 읽지 못했어도 읽은 것은 지우고, 읽기 오류를 첫 오류로 돌려준다(비우기 성공으로 보지 않는다).
    let (names, listing_error) = trash.names()?;
    let mut first_error = listing_error;
    for name in names {
        if let Err(e) = trash.remove(&name) {
            first_error.get_or_insert(e);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// 휴지통 바로 아래 항목의 이름: `.`으로 시작하지 않는 한 조각. 그 밖의 경로는 거절한다.
fn check_trash_name(name: &str) -> io::Result<()> {
    let mut parts = Path::new(name).components();
    let single = matches!(parts.next(), Some(Component::Normal(_))) && parts.next().is_none();
    if !single || name.contains('/') || name.starts_with('.') {
        return Err(invalid_path());
    }
    Ok(())
}

/// 영구 삭제의 기준이 되는 열어 둔 휴지통 폴더. 지우기는 연 폴더 서술자를 기준으로 하고 경로를 다시 풀지 않는다:
/// 확인한 뒤에 `.trash` 경로가 다른 폴더나 링크로 바뀌어도 그 밖을 지우지 않는다. 시스템 함수를 직접 선언해 쓴다(새 의존성 없음).
#[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
struct TrashDir(std::os::fd::OwnedFd);

#[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
mod trash_fd {
    use super::TrashDir;
    use std::ffi::{CStr, CString, OsStr, OsString, c_char, c_int, c_void};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd, RawFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::path::Path;

    #[cfg(target_os = "macos")]
    mod c {
        pub const AT_FDCWD: i32 = -2;
        pub const O_NOFOLLOW: i32 = 0x0100;
        pub const O_DIRECTORY: i32 = 0x0010_0000;
        pub const O_CLOEXEC: i32 = 0x0100_0000;
        pub const AT_REMOVEDIR: i32 = 0x0080;
        pub const ELOOP: i32 = 62;
        /// `struct dirent`의 `d_name` 자리(d_ino 8, d_seekoff 8, d_reclen 2, d_namlen 2, d_type 1).
        pub const NAME_OFFSET: usize = 21;
    }
    #[cfg(target_os = "linux")]
    mod c {
        pub const AT_FDCWD: i32 = -100;
        #[cfg(target_arch = "x86_64")]
        pub const O_NOFOLLOW: i32 = 0o400000;
        #[cfg(target_arch = "x86_64")]
        pub const O_DIRECTORY: i32 = 0o200000;
        #[cfg(target_arch = "aarch64")]
        pub const O_NOFOLLOW: i32 = 0o100000;
        #[cfg(target_arch = "aarch64")]
        pub const O_DIRECTORY: i32 = 0o40000;
        pub const O_CLOEXEC: i32 = 0o2000000;
        pub const AT_REMOVEDIR: i32 = 0x200;
        pub const ELOOP: i32 = 40;
        /// 64비트 `struct dirent`의 `d_name` 자리(d_ino 8, d_off 8, d_reclen 2, d_type 1).
        pub const NAME_OFFSET: usize = 19;
    }
    const ENOTDIR: i32 = 20;

    unsafe extern "C" {
        fn openat(dirfd: c_int, path: *const c_char, flags: c_int, ...) -> c_int;
        fn unlinkat(dirfd: c_int, path: *const c_char, flags: c_int) -> c_int;
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "fdopendir$INODE64")]
        fn fdopendir(fd: c_int) -> *mut c_void;
        #[cfg_attr(all(target_os = "macos", target_arch = "x86_64"), link_name = "readdir$INODE64")]
        fn readdir(dir: *mut c_void) -> *const u8;
        fn closedir(dir: *mut c_void) -> c_int;
        #[cfg_attr(target_os = "macos", link_name = "__error")]
        #[cfg_attr(target_os = "linux", link_name = "__errno_location")]
        fn errno_location() -> *mut c_int;
    }

    fn c_name(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
    }

    /// `dirfd` 기준의 `name` 폴더를 연다. `name`이 링크면 따라가지 않고 실패한다(ELOOP), 폴더가 아니면 ENOTDIR.
    fn open_dir_at(dirfd: RawFd, name: &CStr) -> io::Result<OwnedFd> {
        // SAFETY: name은 이 호출 동안 살아 있는 NUL로 끝나는 문자열이다. 만들지 않으므로 mode 인자는 없다.
        let fd = unsafe { openat(dirfd, name.as_ptr(), c::O_NOFOLLOW | c::O_DIRECTORY | c::O_CLOEXEC) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: 방금 연 서술자이고 다른 곳이 갖고 있지 않다.
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// 열어 둔 폴더 바로 아래의 이름들(`.`·`..` 제외)과, 끝까지 읽지 못했으면 그 오류.
    /// 따로 연 서술자로 읽어 읽기 위치를 나누지 않는다.
    fn names_in(dir: &OwnedFd) -> io::Result<(Vec<OsString>, Option<io::Error>)> {
        let reader = open_dir_at(dir.as_raw_fd(), c".")?;
        // SAFETY: 성공하면 서술자는 DIR이 갖는다(closedir이 닫는다). 실패하면 그대로 우리 것이다.
        let handle = unsafe { fdopendir(reader.as_raw_fd()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let _ = reader.into_raw_fd();
        let mut names = Vec::new();
        let mut error = None;
        loop {
            // readdir은 끝과 오류 모두 null이라 errno로 가른다(끝이면 errno를 바꾸지 않는다).
            // SAFETY: errno_location은 이 스레드의 errno 자리를 돌려준다. handle은 열린 DIR이고,
            // 돌려준 항목은 다음 readdir 전까지 유효하다.
            let entry = unsafe {
                *errno_location() = 0;
                readdir(handle)
            };
            if entry.is_null() {
                // SAFETY: 위와 같다.
                let code = unsafe { *errno_location() };
                if code != 0 {
                    error = Some(io::Error::from_raw_os_error(code));
                }
                break;
            }
            // SAFETY: d_name은 NAME_OFFSET에서 시작하는 NUL로 끝나는 이름이다.
            let name = unsafe { CStr::from_ptr(entry.add(c::NAME_OFFSET).cast()) }.to_bytes();
            if name != b"." && name != b".." {
                names.push(OsString::from_vec(name.to_vec()));
            }
        }
        // SAFETY: handle은 열린 DIR이고 이 뒤로 쓰지 않는다.
        unsafe { closedir(handle) };
        Ok((names, error))
    }

    /// `dir` 바로 아래의 `name`을 지운다. 폴더면 안의 것부터, 그 밖(파일·링크)은 그것만. 링크를 따라가지 않는다.
    fn remove_at(dir: &OwnedFd, name: &OsStr) -> io::Result<()> {
        let c_name = c_name(name)?;
        let flags = match open_dir_at(dir.as_raw_fd(), &c_name) {
            Ok(child) => {
                let (names, error) = names_in(&child)?;
                for entry in names {
                    remove_at(&child, &entry)?;
                }
                if let Some(e) = error {
                    return Err(e);
                }
                c::AT_REMOVEDIR
            }
            Err(e) if matches!(e.raw_os_error(), Some(ENOTDIR) | Some(c::ELOOP)) => 0,
            Err(e) => return Err(e),
        };
        // SAFETY: c_name은 이 호출 동안 살아 있는 NUL로 끝나는 문자열이다.
        if unsafe { unlinkat(dir.as_raw_fd(), c_name.as_ptr(), flags) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    impl TrashDir {
        /// 휴지통 폴더를 연다. 아직 없으면 None. `.trash`가 링크거나 폴더가 아니면 오류다.
        pub(super) fn open(root: &Path) -> io::Result<Option<TrashDir>> {
            match open_dir_at(c::AT_FDCWD, &c_name(root.join(super::TRASH_DIR).as_os_str())?) {
                Ok(fd) => Ok(Some(TrashDir(fd))),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
                Err(e) if matches!(e.raw_os_error(), Some(ENOTDIR) | Some(c::ELOOP)) => {
                    Err(io::Error::other("휴지통이 폴더가 아니거나 링크다"))
                }
                Err(e) => Err(e),
            }
        }

        pub(super) fn names(&self) -> io::Result<(Vec<OsString>, Option<io::Error>)> {
            names_in(&self.0)
        }

        pub(super) fn remove(&self, name: &OsStr) -> io::Result<()> {
            remove_at(&self.0, name)
        }
    }
}

/// 서술자 기준으로 지울 수 없는 플랫폼(Windows 등)에서는 영구 삭제·비우기를 하지 않는다:
/// 확인한 경로로 지우면 확인과 지우기 사이에 경로가 바뀌었을 때 휴지통 밖을 지울 수 있다. 휴지통이 없으면 비울 것도 없다.
#[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))))]
enum TrashDir {}

#[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))))]
impl TrashDir {
    fn open(root: &Path) -> io::Result<Option<TrashDir>> {
        match trash_dir(root)? {
            None => Ok(None),
            Some(_) => Err(io::Error::new(io::ErrorKind::Unsupported, "이 플랫폼에서는 휴지통을 안전하게 지울 수 없다")),
        }
    }

    fn names(&self) -> io::Result<(Vec<std::ffi::OsString>, Option<io::Error>)> {
        match *self {}
    }

    fn remove(&self, _: &std::ffi::OsStr) -> io::Result<()> {
        match *self {}
    }
}

/// `src`를 `dst`로 옮기되 `dst`에 무엇이 있으면 덮어쓰지 않고 `AlreadyExists`다. 이름을 미리 비교한 뒤에
/// 앱 밖에서 같은 이름이 생겨도 덮어쓰지 않게, 마지막 파일 작업 자체가 운영체제의 '덮어쓰지 않는 이름 바꾸기'다
/// (macOS `renamex_np(RENAME_EXCL)`, Linux `renameat2(RENAME_NOREPLACE)`, Windows `MoveFileExW` 덮어쓰기 없음).
/// 이 기능이 없는 플랫폼·파일 시스템이면 아무것도 건드리지 않고 실패한다. 일반 rename(덮어쓰는 것)은 쓰지 않는다.
/// 자기 이름의 대소문자·정규화만 바꾸는 경우(대소문자를 가리지 않는 파일 시스템에서는 `dst`가 `src` 자신으로 보인다)는
/// 같은 폴더의 숨은 임시 이름을 거쳐 두 번 모두 덮어쓰지 않게 옮긴다. 두 번째가 실패하면 원래 이름으로 되돌린다.
pub(crate) fn rename_no_replace(src: &Path, dst: &Path) -> io::Result<()> {
    let name = |p: &Path| p.file_name().map(|n| same_name_key(&n.to_string_lossy()));
    if src.parent() != dst.parent() || name(src) != name(dst) {
        return sys::rename_exclusive(src, dst);
    }
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let tmp = loop {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let tmp = src.with_file_name(format!(".mindleaf-renaming-{}-{n}", std::process::id()));
        match sys::rename_exclusive(src, &tmp) {
            Ok(()) => break tmp,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    sys::rename_exclusive(&tmp, dst).inspect_err(|_| {
        let _ = sys::rename_exclusive(&tmp, src);
    })
}

/// 운영체제의 덮어쓰지 않는 이름 바꾸기. 시스템 라이브러리 함수를 직접 선언해 쓴다(새 의존성 없음).
mod sys {
    use std::io;
    use std::path::Path;

    #[cfg(unix)]
    fn c_path(path: &Path) -> io::Result<std::ffi::CString> {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
    }

    #[cfg(target_os = "macos")]
    pub fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
        use std::ffi::{c_char, c_int, c_uint};
        const RENAME_EXCL: c_uint = 0x0000_0004;
        unsafe extern "C" {
            fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int;
        }
        let (from, to) = (c_path(src)?, c_path(dst)?);
        // SAFETY: 두 인자는 이 호출 동안 살아 있는 NUL로 끝나는 경로다.
        if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), RENAME_EXCL) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    #[cfg(target_os = "linux")]
    pub fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
        use std::ffi::{c_char, c_int, c_uint};
        const AT_FDCWD: c_int = -100;
        const RENAME_NOREPLACE: c_uint = 1;
        unsafe extern "C" {
            fn renameat2(olddirfd: c_int, oldpath: *const c_char, newdirfd: c_int, newpath: *const c_char, flags: c_uint) -> c_int;
        }
        let (from, to) = (c_path(src)?, c_path(dst)?);
        // SAFETY: 두 인자는 이 호출 동안 살아 있는 NUL로 끝나는 경로다.
        if unsafe { renameat2(AT_FDCWD, from.as_ptr(), AT_FDCWD, to.as_ptr(), RENAME_NOREPLACE) } == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    #[cfg(windows)]
    pub fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let (from, to) = (wide(src), wide(dst));
        // SAFETY: 두 인자는 이 호출 동안 살아 있는 NUL로 끝나는 경로다. 플래그 0은 대상이 있으면 실패한다.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } != 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    pub fn rename_exclusive(_: &Path, _: &Path) -> io::Result<()> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "덮어쓰지 않는 이름 바꾸기를 지원하지 않는 플랫폼"))
    }
}

/// 이름 바꾸기·이동의 대상: 목록에 보이는 폴더나 노트(링크가 아닌 것). 실제 경로와 파일 이름.
fn resolve_entry(root: &Path, rel: &str) -> io::Result<(PathBuf, String)> {
    if rel.is_empty() {
        return Err(invalid_path());
    }
    let path = resolve(root, rel, true)?;
    let meta = fs::symlink_metadata(&path)?;
    let file_name = rel.rsplit('/').next().unwrap_or(rel).to_string();
    if !(meta.is_dir() || (meta.is_file() && note_stem(&file_name).is_some())) {
        return Err(invalid_path());
    }
    Ok((path, file_name))
}

/// 쓸 수 있는 이름: 비어 있지 않고, `/ \ : * ? " < > |`가 없고, `.`으로 시작하거나 끝나지 않는다.
/// 숨김 항목이 되거나 Windows·GitHub에서 문제가 되는 이름을 막는다. 화면의 `rules.ts`와 같은 규칙이다.
pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
}

/// 이름 비교 키: NFC·소문자(macOS 파일 시스템처럼 대소문자와 정규화 차이를 같은 이름으로 본다).
pub(crate) fn same_name_key(name: &str) -> String {
    name.nfc().collect::<String>().to_lowercase()
}

/// `dir`에 `name`과 같은 이름의 항목(숨김·`.md`가 아닌 파일 포함)이 있는지. `except`는 자기 자신의 이름이다.
fn name_taken(dir: &Path, name: &str, except: Option<&str>) -> io::Result<bool> {
    let key = same_name_key(name);
    for entry in fs::read_dir(dir)? {
        let entry_name = entry?.file_name();
        let entry_name = entry_name.to_string_lossy();
        if Some(entry_name.as_ref()) != except && same_name_key(&entry_name) == key {
            return Ok(true);
        }
    }
    Ok(false)
}

fn parent_rel(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("")
}

fn join_rel(dir: &str, name: &str) -> String {
    if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") }
}

fn already_exists() -> io::Error {
    io::Error::new(io::ErrorKind::AlreadyExists, "같은 이름이 이미 있다")
}

fn invalid_name() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "쓸 수 없는 이름")
}

fn resolve_note(root: &Path, rel: &str) -> io::Result<PathBuf> {
    if note_stem(rel.rsplit('/').next().unwrap_or("")).is_none() {
        return Err(invalid_path());
    }
    resolve(root, rel, true)
}

/// 화면이 준 상대 경로를 보관 폴더 안의 실제 경로로 바꾼다.
/// `..`·절대 경로·숨김 항목·보관 폴더 밖으로 이어지는 링크·링크인 노트 파일은 거절한다.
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
    // 노트 파일 자체가 링크면 보관 폴더 밖을 읽고 쓸 수 있다. 목록에도 보이지 않는 항목이다.
    if is_file && fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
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

    /// 테스트마다 새 임시 폴더. 실제 `~/Documents/Mindleaf/`는 건드리지 않는다.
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
    fn mixed_line_endings_keep_each_unedited_line() {
        let t = TempDir::new();
        let file = t.file("섞임.md", b"a\r\nb\nc\r\nd\n");
        let note = read_note(t.path(), "섞임.md").unwrap();
        assert_eq!(note.content, "a\nb\nc\nd\n");

        // 한 줄 안에서 고침: 그 줄의 줄바꿈도 그대로.
        write_note(t.path(), "섞임.md", "a\nb\ncc\nd\n", note.format).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"a\r\nb\ncc\r\nd\n");

        // 맨 앞에 줄을 더함: 기존 줄은 그대로, 새 줄은 더 많은 쪽(CRLF).
        write_note(t.path(), "섞임.md", "z\na\nb\ncc\nd\n", note.format).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"z\r\na\r\nb\ncc\r\nd\n");

        // 가운데 줄을 지움: 남은 줄은 그대로.
        write_note(t.path(), "섞임.md", "z\na\ncc\nd\n", note.format).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"z\r\na\r\ncc\r\nd\n");
    }

    #[test]
    fn line_endings_follow_unedited_lines_through_inserts_and_edits() {
        let t = TempDir::new();
        let file = t.file("섞임2.md", b"head\r\nkeep\nlast\r\n");
        let note = read_note(t.path(), "섞임2.md").unwrap();

        // 맨 앞에 줄을 더하고 마지막 줄을 고침: keep은 LF, 고친 LAST는 last 자리의 CRLF, 새 줄은 더 많은 쪽.
        write_note(t.path(), "섞임2.md", "new\nhead\nkeep\nLAST\n", note.format).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new\r\nhead\r\nkeep\nLAST\r\n");

        // 가운데 줄을 지우고 다른 줄을 고침.
        write_note(t.path(), "섞임2.md", "NEW\nkeep\nLAST\n", note.format).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"NEW\r\nkeep\nLAST\r\n");
    }

    #[test]
    fn large_note_keeps_line_endings_when_lines_shift() {
        let t = TempDir::new();
        let mut original = String::new();
        for i in 0..2001 {
            original.push_str(&format!("줄 {i}{}", if i % 2 == 0 { "\n" } else { "\r\n" }));
        }
        let file = t.file("큰 노트.md", original.as_bytes());
        let note = read_note(t.path(), "큰 노트.md").unwrap();

        // 맨 앞에 한 줄을 더하고 마지막 줄을 고친다: 나머지 2000줄은 한 칸씩 밀리지만 줄바꿈은 그대로.
        let edited = format!("새 줄\n{}", note.content.replace("줄 2000\n", "줄 2000!\n"));
        write_note(t.path(), "큰 노트.md", &edited, note.format).unwrap();
        let expected = format!("새 줄\n{}", original.replace("줄 2000\n", "줄 2000!\n"));
        assert_eq!(String::from_utf8(fs::read(&file).unwrap()).unwrap(), expected);
    }

    #[test]
    fn long_note_name_can_be_saved() {
        let t = TempDir::new();
        // 241바이트 이름(한글 80자 = 240바이트 + "a"), 확장자까지 244바이트.
        let name = format!("{}a.md", "가".repeat(80));
        let file = t.file(&name, b"old");
        write_note(t.path(), &name, "new", LF).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
    }

    #[test]
    #[cfg(unix)]
    fn existing_file_with_the_temp_name_is_left_alone() {
        let t = TempDir::new();
        let file = t.file("a.md", b"old");
        // 이 테스트 실행에서 나올 임시 이름을 미리 차지해 둔다(다른 테스트가 번호를 먼저 쓸 수 있어 넉넉히).
        let squatters: Vec<_> = (0..256)
            .map(|n| t.file(&format!(".mindleaf-saving-{}-{n}", std::process::id()), b"someone else"))
            .collect();

        write_note(t.path(), "a.md", "new", LF).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
        for squatter in squatters {
            assert_eq!(fs::read(&squatter).unwrap(), b"someone else");
        }
    }

    #[test]
    #[cfg(unix)]
    fn write_replaces_whole_file_keeps_permissions_and_leaves_no_temp_file() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempDir::new();
        let file = t.file("권한.md", b"old");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();

        write_note(t.path(), "권한.md", "new", LF).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"new");
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        let names: Vec<_> = fs::read_dir(t.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, ["권한.md"]);

        // 임시 파일은 만들 때부터 다른 사용자가 읽을 수 없다(바꿔 넣기 직전에 원래 권한을 입는다).
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        write_note(t.path(), "권한.md", "newer", LF).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o644);
    }

    #[test]
    fn write_into_missing_folder_fails_without_leftovers() {
        let t = TempDir::new();
        assert!(write_note(t.path(), "없는 폴더/a.md", "x", LF).is_err());
        assert!(fs::read_dir(t.path()).unwrap().next().is_none());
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
        std::os::unix::fs::symlink(t.path().join("밖.md"), root.join("개발/링크 노트.md")).unwrap();

        for rel in [
            "../밖.md",
            "개발/../../밖.md",
            "/밖.md",
            ".git/x.md",
            "메모.txt",
            "",
            "개발//a.md",
            "링크/밖.md",
            "개발/링크 노트.md",
        ] {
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
    fn rename_never_overwrites_an_existing_name() {
        let t = TempDir::new();
        let a = t.file("a.md", b"aaa");
        let b = t.file("b.md", b"bbb");
        assert_eq!(rename_entry(t.path(), "a.md", "b").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&a).unwrap(), b"aaa");
        assert_eq!(fs::read(&b).unwrap(), b"bbb");
    }

    #[test]
    fn new_folder_numbers_names_and_skips_files_with_the_name() {
        let t = TempDir::new();
        t.dir("일상");
        assert_eq!(create_folder(t.path(), "").unwrap(), "새 폴더");
        assert_eq!(create_folder(t.path(), "").unwrap(), "새 폴더 2");
        t.file("일상/새 폴더", b"file");
        assert_eq!(create_folder(t.path(), "일상").unwrap(), "일상/새 폴더 2");
        assert!(t.path().join("일상/새 폴더 2").is_dir());
        assert!(create_folder(t.path(), "없는 폴더").is_err());
    }

    #[test]
    fn rename_note_keeps_extension_and_bytes_and_leaves_no_old_file() {
        let t = TempDir::new();
        t.file("개발/읽을 것.MD", b"abc\r\n");
        assert_eq!(rename_entry(t.path(), "개발/읽을 것.MD", "독서 목록").unwrap(), "개발/독서 목록.MD");
        assert_eq!(fs::read(t.path().join("개발/독서 목록.MD")).unwrap(), b"abc\r\n");
        let names: Vec<_> = fs::read_dir(t.path().join("개발")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, ["독서 목록.MD"]);
    }

    #[test]
    fn rename_folder_moves_its_contents() {
        let t = TempDir::new();
        t.file("개발/rust/소유권.md", b"own");
        assert_eq!(rename_entry(t.path(), "개발", "공부").unwrap(), "공부");
        assert_eq!(fs::read(t.path().join("공부/rust/소유권.md")).unwrap(), b"own");
        assert!(!t.path().join("개발").exists());
    }

    #[test]
    fn rename_same_name_rules() {
        let t = TempDir::new();
        t.file("abc.md", b"x");
        t.file("메모.txt", b"hidden from list");
        t.dir("메모");
        t.dir("폴더");
        t.file("Note.md", b"n");

        // 대소문자만 바꾸기는 된다(자기 자신은 빼고 본다).
        assert_eq!(rename_entry(t.path(), "abc.md", "ABC").unwrap(), "ABC.md");
        assert_eq!(fs::read(t.path().join("ABC.md")).unwrap(), b"x");
        // 대소문자만 다른 다른 항목은 같은 이름이다.
        assert_eq!(rename_entry(t.path(), "ABC.md", "note").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        // NFD로 적어도 같은 이름이다.
        assert_eq!(
            rename_entry(t.path(), "폴더", "\u{1106}\u{1166}\u{1106}\u{1169}").unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        // 목록에 보이지 않는 항목과 겹쳐도 같은 이름이다.
        assert_eq!(rename_entry(t.path(), "폴더", "메모.txt").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        // 폴더 `메모`와 노트 `메모`(메모.md)는 다른 이름이다.
        assert_eq!(rename_entry(t.path(), "Note.md", "메모").unwrap(), "메모.md");
        // 원래 이름 그대로면 아무것도 하지 않는다.
        assert_eq!(rename_entry(t.path(), "메모.md", "메모").unwrap(), "메모.md");
        assert!(t.path().join("폴더").is_dir());
    }

    #[test]
    fn rename_rejects_unusable_names_and_paths() {
        let t = TempDir::new();
        t.file("a.md", b"a");
        for name in ["", "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", ".숨김", "끝.", ".."] {
            assert_eq!(rename_entry(t.path(), "a.md", name).unwrap_err().kind(), io::ErrorKind::InvalidInput, "{name}");
        }
        for rel in ["", "../a.md", "/a.md", "없음.md"] {
            assert!(rename_entry(t.path(), rel, "b").is_err(), "{rel}");
        }
        assert_eq!(fs::read(t.path().join("a.md")).unwrap(), b"a");
    }

    #[test]
    fn move_note_and_folder_keep_contents() {
        let t = TempDir::new();
        t.file("시작하기.md", b"welcome");
        t.file("개발/rust/소유권.md", b"own");
        t.dir("일상");

        assert_eq!(move_entry(t.path(), "시작하기.md", "일상").unwrap(), "일상/시작하기.md");
        assert_eq!(fs::read(t.path().join("일상/시작하기.md")).unwrap(), b"welcome");
        assert!(!t.path().join("시작하기.md").exists());

        assert_eq!(move_entry(t.path(), "개발/rust", "일상").unwrap(), "일상/rust");
        assert_eq!(fs::read(t.path().join("일상/rust/소유권.md")).unwrap(), b"own");
        assert!(!t.path().join("개발/rust").exists());

        assert_eq!(move_entry(t.path(), "일상/시작하기.md", "").unwrap(), "시작하기.md");
    }

    #[test]
    fn move_never_overwrites_and_refuses_own_folder_or_below() {
        let t = TempDir::new();
        t.file("제목 없음.md", b"top");
        t.file("일상/제목 없음.md", b"inner");
        t.file("개발/rust/소유권.md", b"own");

        assert_eq!(move_entry(t.path(), "제목 없음.md", "일상").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(t.path().join("제목 없음.md")).unwrap(), b"top");
        assert_eq!(fs::read(t.path().join("일상/제목 없음.md")).unwrap(), b"inner");

        for (rel, dest) in [("개발", "개발"), ("개발", "개발/rust"), ("개발/rust", "개발"), ("제목 없음.md", "")] {
            assert_eq!(move_entry(t.path(), rel, dest).unwrap_err().kind(), io::ErrorKind::InvalidInput, "{rel} → {dest}");
        }
        for (rel, dest) in [("../x.md", ""), ("제목 없음.md", ".."), ("제목 없음.md", "없는 폴더"), ("없음.md", "일상")] {
            assert!(move_entry(t.path(), rel, dest).is_err(), "{rel} → {dest}");
        }
        assert_eq!(fs::read(t.path().join("개발/rust/소유권.md")).unwrap(), b"own");
    }

    #[test]
    fn final_rename_refuses_a_name_that_appeared_after_the_check() {
        // 이름 비교 뒤에 앱 밖에서 같은 이름이 생긴 경우: 마지막 파일 작업이 덮어쓰지 않는다.
        let t = TempDir::new();
        let a = t.file("a.md", b"aaa");
        let b = t.file("b.md", b"bbb");
        assert_eq!(rename_no_replace(&a, &b).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&a).unwrap(), b"aaa");
        assert_eq!(fs::read(&b).unwrap(), b"bbb");

        t.file("폴더/안.md", b"in");
        t.file("다른 폴더/남.md", b"other");
        let err = rename_no_replace(&t.path().join("폴더"), &t.path().join("다른 폴더")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(t.path().join("폴더/안.md")).unwrap(), b"in");
        assert_eq!(fs::read(t.path().join("다른 폴더/남.md")).unwrap(), b"other");

        // 빈 폴더 자리도 덮어쓰지 않는다.
        t.dir("빈 폴더");
        let err = rename_no_replace(&t.path().join("폴더"), &t.path().join("빈 폴더")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert!(t.path().join("폴더/안.md").is_file());

        // 덮어쓰지 않는 길로 옮겨도 바이트와 남는 항목은 같다.
        rename_no_replace(&a, &t.path().join("c.md")).unwrap();
        assert_eq!(fs::read(t.path().join("c.md")).unwrap(), b"aaa");
        assert!(!a.exists());
        rename_no_replace(&t.path().join("폴더"), &t.path().join("새 이름")).unwrap();
        assert_eq!(fs::read(t.path().join("새 이름/안.md")).unwrap(), b"in");
        assert!(!t.path().join("폴더").exists());
    }

    #[test]
    fn case_only_rename_goes_through_a_hidden_name_and_leaves_nothing_behind() {
        let t = TempDir::new();
        t.file("abc.md", b"note");
        t.file("memo/안.md", b"in");
        assert_eq!(rename_entry(t.path(), "abc.md", "ABC").unwrap(), "ABC.md");
        assert_eq!(rename_entry(t.path(), "memo", "Memo").unwrap(), "Memo");
        let mut names: Vec<_> = fs::read_dir(t.path()).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["ABC.md", "Memo"]);
        assert_eq!(fs::read(t.path().join("ABC.md")).unwrap(), b"note");
        assert_eq!(fs::read(t.path().join("Memo/안.md")).unwrap(), b"in");
    }

    #[test]
    #[cfg(unix)]
    fn rename_and_move_refuse_links() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        fs::create_dir_all(root.join("일상")).unwrap();
        t.file("밖.md", b"secret");
        std::os::unix::fs::symlink(t.path().join("밖.md"), root.join("링크.md")).unwrap();
        std::os::unix::fs::symlink(t.path(), root.join("링크 폴더")).unwrap();

        assert_eq!(rename_entry(&root, "링크.md", "a").unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(move_entry(&root, "링크 폴더", "일상").unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(move_entry(&root, "링크.md", "일상").unwrap_err().kind(), io::ErrorKind::InvalidInput);
        assert_eq!(fs::read(t.path().join("밖.md")).unwrap(), b"secret");
    }

    fn tree_names(nodes: &[TreeNode]) -> Vec<String> {
        nodes
            .iter()
            .map(|n| match n {
                TreeNode::Folder { name, .. } => format!("{name}/"),
                TreeNode::Note { name, .. } => name.clone(),
            })
            .collect()
    }

    fn trash_names(root: &Path) -> Vec<String> {
        let mut names: Vec<_> =
            fs::read_dir(root.join(".trash")).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    #[test]
    fn trash_moves_note_and_folder_flat_with_their_bytes() {
        let t = TempDir::new();
        t.file("시작하기.md", b"welcome");
        t.file("개발/rust/소유권.md", b"own");
        t.file("개발/그림.png", b"png");
        t.file("일상/장보기.MD", b"milk\r\n");

        assert_eq!(trash_entry(t.path(), "시작하기.md").unwrap(), "시작하기.md");
        assert_eq!(trash_entry(t.path(), "일상/장보기.MD").unwrap(), "장보기.MD");
        assert_eq!(trash_entry(t.path(), "개발").unwrap(), "개발");
        assert_eq!(fs::read(t.path().join(".trash/시작하기.md")).unwrap(), b"welcome");
        assert_eq!(fs::read(t.path().join(".trash/장보기.MD")).unwrap(), b"milk\r\n");
        assert_eq!(fs::read(t.path().join(".trash/개발/rust/소유권.md")).unwrap(), b"own");
        assert_eq!(fs::read(t.path().join(".trash/개발/그림.png")).unwrap(), b"png");
        assert!(!t.path().join("시작하기.md").exists() && !t.path().join("개발").exists());
        // 지운 것은 목록에 보이지 않는다.
        assert_eq!(tree_names(&list_tree(t.path()).unwrap()), ["일상/"]);
    }

    #[test]
    fn trash_numbers_same_names_and_never_overwrites() {
        let t = TempDir::new();
        t.file(".trash/읽을 것.md", b"first");
        t.file(".trash/.메모", b"hidden");
        t.file("읽을 것.md", b"second");
        t.file("일상/읽을 것.md", b"third");
        t.file("메모/안.md", b"in");
        t.file("NOTE.md", b"upper");
        t.file(".trash/note.md", b"lower");
        // NFD로 적힌 같은 이름(같은 폴더에 NFC 이름과 함께 두면 macOS에서는 한 파일이다)
        t.file("개발/\u{110B}\u{1175}\u{11B0}\u{110B}\u{1173}\u{11AF} \u{1100}\u{1165}\u{11BA}.md", b"nfd");

        assert_eq!(trash_entry(t.path(), "읽을 것.md").unwrap(), "읽을 것 2.md");
        assert_eq!(trash_entry(t.path(), "일상/읽을 것.md").unwrap(), "읽을 것 3.md");
        // 폴더 `메모`와 숨김 파일 `.메모`는 다른 이름이다.
        assert_eq!(trash_entry(t.path(), "메모").unwrap(), "메모");
        assert_eq!(trash_entry(t.path(), "NOTE.md").unwrap(), "NOTE 2.md");
        let nfd = "\u{110B}\u{1175}\u{11B0}\u{110B}\u{1173}\u{11AF} \u{1100}\u{1165}\u{11BA}";
        assert_eq!(trash_entry(t.path(), &format!("개발/{nfd}.md")).unwrap(), format!("{nfd} 4.md"));
        assert_eq!(fs::read(t.path().join(".trash/읽을 것.md")).unwrap(), b"first");
        assert_eq!(fs::read(t.path().join(".trash/읽을 것 2.md")).unwrap(), b"second");
        assert_eq!(fs::read(t.path().join(".trash/읽을 것 3.md")).unwrap(), b"third");
        assert_eq!(fs::read(t.path().join(".trash/note.md")).unwrap(), b"lower");
        assert_eq!(fs::read(t.path().join(".trash/NOTE 2.md")).unwrap(), b"upper");
    }

    #[test]
    fn numbered_trash_names_fit_the_file_name_limit() {
        // 이름 251바이트 + `.md` = 254바이트. 번호 ` 2`를 그대로 붙이면 256바이트라 만들 수 없다.
        let stem = format!("{}ab", "가".repeat(83));
        let t = TempDir::new();
        for dir in ["a", "b", "c"] {
            t.file(&format!("{dir}/{stem}.md"), dir.as_bytes());
        }
        assert_eq!(trash_entry(t.path(), &format!("a/{stem}.md")).unwrap(), format!("{stem}.md"));
        // 글자 경계에서 줄인다: `ab`의 `b`가 빠지고 번호가 붙는다(250 + ` 2.md` = 255바이트).
        let cut = format!("{}a", "가".repeat(83));
        assert_eq!(trash_entry(t.path(), &format!("b/{stem}.md")).unwrap(), format!("{cut} 2.md"));
        assert_eq!(trash_entry(t.path(), &format!("c/{stem}.md")).unwrap(), format!("{cut} 3.md"));
        assert_eq!(fs::read(t.path().join(format!(".trash/{cut} 3.md"))).unwrap(), b"c");
        // 한글 가운데에서 자르지 않는다.
        assert_eq!(numbered_name(&"가".repeat(85), 2, ".md"), format!("{} 2.md", "가".repeat(83)));
    }

    #[test]
    fn trash_list_follows_the_list_rules_with_trash_relative_paths() {
        let t = TempDir::new();
        assert!(list_trash(t.path()).unwrap().is_empty());
        t.file(".trash/읽을 것.md", b"");
        t.file(".trash/rust/소유권.md", b"");
        t.file(".trash/rust/그림.png", b"");
        t.file(".trash/.DS_Store", b"");
        t.file(".trash/메모.txt", b"");
        let tree = list_trash(t.path()).unwrap();
        assert_eq!(tree_names(&tree), ["rust/", "읽을 것"]);
        let TreeNode::Folder { path, children, .. } = &tree[0] else { panic!("folder") };
        assert_eq!(path, "rust");
        assert_eq!(children, &vec![TreeNode::Note { name: "소유권".into(), path: "rust/소유권.md".into() }]);
    }

    #[test]
    fn restore_moves_back_into_any_folder_and_never_overwrites() {
        let t = TempDir::new();
        t.file(".trash/장보기.md", b"milk");
        t.file(".trash/rust/소유권.md", b"own");
        t.file(".trash/읽을 것 2.md", b"second");
        t.file("일상/장보기.md", b"new one");
        t.dir("개발");

        assert_eq!(restore_entry(t.path(), "장보기.md", "일상").unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(t.path().join(".trash/장보기.md")).unwrap(), b"milk");
        assert_eq!(fs::read(t.path().join("일상/장보기.md")).unwrap(), b"new one");

        assert_eq!(restore_entry(t.path(), "장보기.md", "").unwrap(), "장보기.md");
        assert_eq!(restore_entry(t.path(), "rust", "개발").unwrap(), "개발/rust");
        assert_eq!(restore_entry(t.path(), "읽을 것 2.md", "일상").unwrap(), "일상/읽을 것 2.md");
        assert_eq!(fs::read(t.path().join("장보기.md")).unwrap(), b"milk");
        assert_eq!(fs::read(t.path().join("개발/rust/소유권.md")).unwrap(), b"own");
        assert!(trash_names(t.path()).is_empty());
    }

    #[test]
    fn restore_refuses_bad_names_and_destinations() {
        let t = TempDir::new();
        t.file(".trash/메모.md", b"memo");
        t.file(".trash/폴더/안.md", b"in");
        t.file(".trash/그림.png", b"png");
        t.dir("일상");
        for (name, dir) in [
            ("폴더/안.md", ""),
            ("../메모.md", ""),
            ("", ""),
            ("..", ""),
            ("그림.png", ""),
            ("없음.md", ""),
            ("메모.md", ".."),
            ("메모.md", ".trash"),
            ("메모.md", ".trash/폴더"),
            ("메모.md", "없는 폴더"),
        ] {
            assert!(restore_entry(t.path(), name, dir).is_err(), "{name} → {dir}");
        }
        assert_eq!(trash_names(t.path()), ["그림.png", "메모.md", "폴더"]);
    }

    #[test]
    #[cfg(unix)]
    fn trash_and_restore_refuse_a_trash_that_is_a_link_or_a_file() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        t.file("밖/메모.md", b"outside");
        t.file("vault/시작하기.md", b"welcome");
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash")).unwrap();
        assert!(trash_entry(&root, "시작하기.md").is_err());
        assert!(restore_entry(&root, "메모.md", "").is_err());
        assert!(list_trash(&root).is_err());
        assert_eq!(fs::read(root.join("시작하기.md")).unwrap(), b"welcome");
        assert_eq!(fs::read(t.path().join("밖/메모.md")).unwrap(), b"outside");

        let t = TempDir::new();
        t.file(".trash", b"file");
        t.file("시작하기.md", b"welcome");
        assert!(trash_entry(t.path(), "시작하기.md").is_err());
        assert_eq!(fs::read(t.path().join("시작하기.md")).unwrap(), b"welcome");
    }

    #[test]
    #[cfg(unix)]
    fn trash_refuses_links_and_trash_listing_skips_them() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        t.file("밖.md", b"secret");
        fs::create_dir_all(root.join(".trash")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖.md"), root.join("링크.md")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖.md"), root.join(".trash/링크.md")).unwrap();
        assert!(trash_entry(&root, "링크.md").is_err());
        assert!(list_trash(&root).unwrap().is_empty());
        assert!(restore_entry(&root, "링크.md", "").is_err());
    }

    #[test]
    #[cfg(not(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))))]
    fn purge_and_empty_are_refused_where_removal_cannot_be_pinned_to_the_trash() {
        let t = TempDir::new();
        // 휴지통이 없으면 비울 것도 없다.
        empty_trash(t.path()).unwrap();
        t.file(".trash/메모.md", b"memo");
        t.file(".trash/폴더/안.md", b"in");
        assert_eq!(purge_entry(t.path(), "메모.md").unwrap_err().kind(), io::ErrorKind::Unsupported);
        assert_eq!(empty_trash(t.path()).unwrap_err().kind(), io::ErrorKind::Unsupported);
        assert_eq!(fs::read(t.path().join(".trash/메모.md")).unwrap(), b"memo");
        assert_eq!(fs::read(t.path().join(".trash/폴더/안.md")).unwrap(), b"in");
    }

    #[test]
    fn purge_refuses_anything_but_a_name_directly_under_the_trash() {
        let t = TempDir::new();
        t.file(".trash/메모.md", b"memo");
        t.file(".trash/폴더/안.md", b"in");
        t.file("밖.md", b"outside");
        t.file("폴더/안.md", b"vault");
        for name in ["", ".", "..", "../밖.md", "/밖.md", "폴더/안.md", "폴더/", ".trash", "../폴더", "없음.md"] {
            assert!(purge_entry(t.path(), name).is_err(), "{name}");
        }
        assert_eq!(fs::read(t.path().join(".trash/메모.md")).unwrap(), b"memo");
        assert_eq!(fs::read(t.path().join(".trash/폴더/안.md")).unwrap(), b"in");
        assert_eq!(fs::read(t.path().join("밖.md")).unwrap(), b"outside");
        assert_eq!(fs::read(t.path().join("폴더/안.md")).unwrap(), b"vault");
    }

    #[test]
    #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
    fn purge_removes_one_trash_item_with_its_contents() {
        let t = TempDir::new();
        t.file(".trash/메모.md", b"memo");
        t.file(".trash/폴더/안.md", b"in");
        t.file(".trash/폴더/그림.png", b"png");
        t.file("폴더/안.md", b"vault");
        purge_entry(t.path(), "폴더").unwrap();
        purge_entry(t.path(), "메모.md").unwrap();
        assert!(fs::read_dir(t.path().join(".trash")).unwrap().next().is_none());
        assert_eq!(fs::read(t.path().join("폴더/안.md")).unwrap(), b"vault");
    }

    #[test]
    #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
    fn empty_trash_removes_hidden_and_non_note_files_and_nothing_else() {
        let t = TempDir::new();
        // 휴지통이 없으면 비울 것도 없다.
        empty_trash(t.path()).unwrap();
        t.file(".trash/메모.md", b"memo");
        t.file(".trash/.DS_Store", b"x");
        t.file(".trash/그림.png", b"png");
        t.file(".trash/폴더/.숨김", b"h");
        t.file("시작하기.md", b"keep");
        t.file(".git/config", b"keep");
        empty_trash(t.path()).unwrap();
        assert!(fs::read_dir(t.path().join(".trash")).unwrap().next().is_none());
        assert_eq!(fs::read(t.path().join("시작하기.md")).unwrap(), b"keep");
        assert_eq!(fs::read(t.path().join(".git/config")).unwrap(), b"keep");
    }

    #[test]
    #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
    fn trash_links_are_removed_without_following_them() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        t.file("밖/소중함.md", b"keep");
        fs::create_dir_all(root.join(".trash/폴더")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash/링크")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash/폴더/링크")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash/또 링크")).unwrap();
        purge_entry(&root, "링크").unwrap();
        purge_entry(&root, "폴더").unwrap();
        empty_trash(&root).unwrap();
        assert!(fs::read_dir(root.join(".trash")).unwrap().next().is_none());
        assert_eq!(fs::read(t.path().join("밖/소중함.md")).unwrap(), b"keep");
    }

    #[test]
    #[cfg(any(target_os = "macos", all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64"))))]
    fn removal_stays_in_the_opened_trash_even_if_the_trash_path_is_swapped() {
        // 휴지통을 확인하고 연 뒤에 `.trash`가 바깥을 가리키는 링크로 바뀌어도 바깥의 같은 이름을 지우지 않는다.
        let t = TempDir::new();
        let root = t.path().join("vault");
        t.file("vault/.trash/메모.md", b"trashed");
        t.file("vault/.trash/폴더/안.md", b"in");
        t.file("밖/메모.md", b"outside");
        t.file("밖/폴더/안.md", b"outside in");
        let trash = TrashDir::open(&root).unwrap().unwrap();
        fs::rename(root.join(".trash"), root.join(".trash-moved")).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash")).unwrap();

        trash.remove(std::ffi::OsStr::new("메모.md")).unwrap();
        trash.remove(std::ffi::OsStr::new("폴더")).unwrap();
        assert!(fs::read_dir(root.join(".trash-moved")).unwrap().next().is_none());
        assert_eq!(fs::read(t.path().join("밖/메모.md")).unwrap(), b"outside");
        assert_eq!(fs::read(t.path().join("밖/폴더/안.md")).unwrap(), b"outside in");
        // 바뀐 뒤에 새로 열면 링크라 거절한다.
        assert!(TrashDir::open(&root).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn trash_that_is_a_link_or_a_file_is_refused_and_nothing_is_removed() {
        let t = TempDir::new();
        let root = t.path().join("vault");
        t.file("밖/메모.md", b"keep");
        fs::create_dir_all(&root).unwrap();
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(".trash")).unwrap();
        assert!(purge_entry(&root, "메모.md").is_err());
        assert!(empty_trash(&root).is_err());
        assert_eq!(fs::read(t.path().join("밖/메모.md")).unwrap(), b"keep");

        let t = TempDir::new();
        t.file(".trash", b"file");
        assert!(purge_entry(t.path(), "x.md").is_err());
        assert!(empty_trash(t.path()).is_err());
        assert_eq!(fs::read(t.path().join(".trash")).unwrap(), b"file");
    }

    #[test]
    fn new_note_in_missing_folder_fails() {
        let t = TempDir::new();
        assert!(create_note(t.path(), "없는 폴더").is_err());
        assert!(list_tree(t.path()).unwrap().is_empty());
    }
}
