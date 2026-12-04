//! 노트 폴더의 설정·테마 파일(`.c2kim`). 화면이 값을 검사하고, 여기는 파일을 읽고 고쳐 쓴다.
//! `.c2kim`은 `.`으로 시작해 노트 목록과 노트 명령에는 보이지 않고, 저장소에는 함께 올라간다.

use crate::vault;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const DIR: &str = ".c2kim";
const SETTINGS_FILE: &str = "settings.json";

/// 설정 파일의 한 자리를 바꾼다. `path`는 객체 안으로 들어가는 이름들이다(`["overrides", "color.accent"]`).
/// 항목 이름에 `.`이 들어가므로 한 문자열로 잇지 않는다.
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum Edit {
    Set { path: Vec<String>, value: Value },
    Remove { path: Vec<String> },
}

/// 설정. 파일이 없으면 None이고 폴더를 만들지 않는다. JSON 객체가 아니면 `InvalidData`.
pub fn read_settings(root: &Path) -> io::Result<Option<Map<String, Value>>> {
    let Some(dir) = settings_dir(root)? else { return Ok(None) };
    let path = dir.join(SETTINGS_FILE);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(io::Error::other("설정 파일이 파일이 아니거나 링크다")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    }
    parse_object(&fs::read(path)?).map(Some)
}

/// 읽은 설정에 `edits`를 차례로 적용해 다시 쓴다. 다른 항목(모르는 항목, 값이 이상한 항목)은 그대로 둔다.
/// 파일이 없으면 빈 설정에서 시작해 만든다. 읽을 수 없는 파일(JSON 객체가 아님)은 덮어쓰지 않고 실패한다.
pub fn update_settings(root: &Path, edits: &[Edit]) -> io::Result<()> {
    let mut settings = read_settings(root)?.unwrap_or_default();
    for edit in edits {
        apply(&mut settings, edit)?;
    }
    write_settings(root, &settings)
}

/// 설정 파일을 `settings`로 덮어쓴다(읽을 수 없는 파일을 `기본값으로 다시 만들기`할 때).
pub fn reset_settings(root: &Path, settings: &Map<String, Value>) -> io::Result<()> {
    write_settings(root, settings)
}

/// 설정 파일의 경로. 없으면 `settings`로 만든다(`settings.json 열기`). 링크·폴더 같은 일반 파일이 아닌 것은 열지 않는다.
pub fn settings_file(root: &Path, settings: &Map<String, Value>) -> io::Result<PathBuf> {
    let path = ensure_dir(root)?.join(SETTINGS_FILE);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(io::Error::other("설정 파일이 파일이 아니거나 링크다")),
        // 없으면 만든다. 그사이 다른 쪽이 만들었으면 덮어쓰지 않고 그 파일을 연다.
        Err(e) if e.kind() == io::ErrorKind::NotFound => match create_settings(&path, settings) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if !fs::symlink_metadata(&path)?.is_file() {
                    return Err(io::Error::other("설정 파일이 파일이 아니거나 링크다"));
                }
            }
            other => other?,
        },
        Err(e) => return Err(e),
    }
    Ok(path)
}

/// 없는 설정 파일로만 만든다: 다 쓴 임시 파일을 덮어쓰지 않는 이름 바꾸기로 넣는다. 이미 있으면 `AlreadyExists`.
fn create_settings(path: &Path, settings: &Map<String, Value>) -> io::Result<()> {
    let mut text = serde_json::to_string_pretty(&Value::Object(settings.clone())).map_err(io::Error::other)?;
    text.push('\n');
    let (tmp, mut file) = vault::create_temp_beside(path)?;
    let result = (|| {
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        if let Some(permissions) = default_permissions() {
            fs::set_permissions(&tmp, permissions)?;
        }
        vault::rename_no_replace(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn apply(settings: &mut Map<String, Value>, edit: &Edit) -> io::Result<()> {
    let (Edit::Set { path, .. } | Edit::Remove { path }) = edit;
    let Some((last, parents)) = path.split_last() else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "바꿀 자리가 없다"));
    };
    let mut object = settings;
    for name in parents {
        let entry = object.entry(name.clone()).or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            match edit {
                // 객체가 아닌 값 아래에는 넣을 수 없다: 그 값은 쓸 수 없는 값이었으므로 객체로 바꾼다.
                Edit::Set { .. } => *entry = Value::Object(Map::new()),
                Edit::Remove { .. } => return Ok(()),
            }
        }
        object = entry.as_object_mut().expect("객체로 맞췄다");
    }
    match edit {
        Edit::Set { value, .. } => {
            object.insert(last.clone(), value.clone());
        }
        Edit::Remove { .. } => {
            object.shift_remove(last);
        }
    }
    Ok(())
}

/// 사람이 읽고 고칠 수 있게 들여쓰고 끝에 줄바꿈을 둔다. 다 쓴 임시 파일을 바꿔 넣는다.
fn write_settings(root: &Path, settings: &Map<String, Value>) -> io::Result<()> {
    let path = ensure_dir(root)?.join(SETTINGS_FILE);
    if fs::symlink_metadata(&path).is_ok_and(|m| !m.is_file()) {
        return Err(io::Error::other("설정 파일이 파일이 아니거나 링크다"));
    }
    write_json(&path, &Value::Object(settings.clone()))
}

pub(crate) fn write_json(path: &Path, value: &Value) -> io::Result<()> {
    let mut text = serde_json::to_string_pretty(value).map_err(io::Error::other)?;
    text.push('\n');
    let permissions = fs::metadata(path).ok().map(|m| m.permissions()).or_else(default_permissions);
    vault::replace_file(path, text.as_bytes(), permissions)
}

/// 새 파일은 다른 사용자도 읽을 수 있는 보통 파일로 만든다(노트와 같다).
fn default_permissions() -> Option<fs::Permissions> {
    #[cfg(unix)]
    return Some(std::os::unix::fs::PermissionsExt::from_mode(0o644));
    #[cfg(not(unix))]
    None
}

pub(crate) fn parse_object(bytes: &[u8]) -> io::Result<Map<String, Value>> {
    match serde_json::from_slice(bytes) {
        Ok(Value::Object(object)) => Ok(object),
        _ => Err(io::Error::new(io::ErrorKind::InvalidData, "JSON 객체가 아니다")),
    }
}

const THEMES: &str = "themes";
const THEME_EXT: &str = ".json";
/// 테마 파일로 읽는 크기의 한도. 넘으면 읽을 수 없는 테마다.
const THEME_MAX_BYTES: u64 = 1024 * 1024;
/// 기본 제공 테마의 이름(설정의 `theme` 값). 내 테마 이름으로 쓸 수 없고(대소문자 무시),
/// 손으로 `themes`에 둔 같은 이름의 파일은 목록에 보이지 않는다. 화면의 `src/settings/themes.ts`와 같다.
const BUILTIN_THEMES: [&str; 9] = ["light", "dark", "system", "sand", "dawn", "plum", "ink", "deepsea", "forest"];

/// 내 테마 하나. 이름은 파일 이름(확장자 제외)이다. 읽을 수 없으면(JSON 객체가 아님) `theme`이 None이고 이름은 보인다.
#[derive(Debug, Serialize, PartialEq)]
pub struct ThemeFile {
    pub name: String,
    pub theme: Option<Map<String, Value>>,
}

/// `.c2kim/themes`의 테마들(이름 순). 폴더가 없으면 빈 목록이고 만들지 않는다.
pub fn list_themes(root: &Path) -> io::Result<Vec<ThemeFile>> {
    let Some(dir) = themes_dir(root)? else { return Ok(Vec::new()) };
    let mut themes: Vec<ThemeFile> = theme_files(&dir)?
        .into_iter()
        .map(|(name, path)| {
            let theme = read_limited(&path).ok().and_then(|bytes| parse_object(&bytes).ok());
            ThemeFile { name, theme }
        })
        .collect();
    themes.sort_by_cached_key(|t| vault::sort_key(&t.name));
    Ok(themes)
}

/// `themes` 바로 아래의 테마 파일들(이름, 경로). 이름 하나에 파일 하나다: 대소문자를 가리는 볼륨에서
/// `Bold.json`과 `Bold.JSON`이 함께 있으면 `.json`(없으면 이름 순으로 앞의 것) 하나만 그 테마다. 목록과 삭제가 같은 파일을 가리킨다.
fn theme_files(dir: &Path) -> io::Result<Vec<(String, PathBuf)>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let Ok(file_name) = entry.file_name().into_string() else { continue };
        if entry.file_type()?.is_file() {
            names.push(file_name);
        }
    }
    Ok(pick_theme_files(names).into_iter().map(|(name, file)| (name, dir.join(file))).collect())
}

/// 파일 이름들에서 테마 이름마다 파일 하나를 고른다(`theme_files`의 규칙).
fn pick_theme_files(mut file_names: Vec<String>) -> Vec<(String, String)> {
    file_names.sort();
    let mut picked: Vec<(String, String)> = Vec::new();
    for file_name in file_names {
        let Some(name) = theme_stem(&file_name).filter(|n| is_theme_name(n)) else { continue };
        match picked.iter_mut().find(|(n, _)| n == name) {
            Some(slot) if file_name.ends_with(THEME_EXT) => slot.1 = file_name.clone(),
            Some(_) => {}
            None => picked.push((name.to_string(), file_name.clone())),
        }
    }
    picked
}

/// `name`으로 새 테마 파일을 만든다. 이름 규칙(노트 이름과 같음)에 어긋나면 `InvalidInput`,
/// 기본 제공 테마의 이름이거나 같은 이름(대소문자 무시)의 테마가 있으면 `AlreadyExists`이고 쓰지 않는다.
pub fn save_theme(root: &Path, name: &str, theme: &Map<String, Value>) -> io::Result<()> {
    if !vault::valid_name(name) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "쓸 수 없는 테마 이름"));
    }
    if is_builtin(name) {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "기본 제공 테마의 이름"));
    }
    let dir = ensure_themes_dir(root)?;
    if theme_taken(&dir, name)? {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "같은 이름의 테마가 있다"));
    }
    let mut text = serde_json::to_string_pretty(&Value::Object(theme.clone())).map_err(io::Error::other)?;
    text.push('\n');
    create_new(&dir.join(format!("{name}{THEME_EXT}")), text.as_bytes())
}

/// 테마 파일을 지운다. 목록에 보인 그 파일(`themes` 바로 아래, 확장자 대소문자 그대로)만 지우고 그 밖은 거절한다.
pub fn delete_theme(root: &Path, name: &str) -> io::Result<()> {
    if !is_theme_name(name) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "쓸 수 없는 테마 이름"));
    }
    let dir = themes_dir(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let (_, path) = theme_files(&dir)?
        .into_iter()
        .find(|(n, _)| n == name)
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    fs::remove_file(path)
}

/// 가져온 파일의 내용(`bytes`)을 그대로 `themes`에 복사하고 그 테마의 이름을 돌려준다. 이름은 원래 파일 이름(`stem`)이고,
/// 쓸 수 없는 이름이면 `테마`다. 기본 제공 테마의 이름이나 있는 이름과 겹치면 `이름 2`처럼 번호를 붙인다.
/// JSON 객체가 아니면 `InvalidData`이고 복사하지 않는다.
pub fn import_theme(root: &Path, stem: &str, bytes: &[u8]) -> io::Result<String> {
    parse_object(bytes)?;
    let stem = if vault::valid_name(stem) { stem } else { "테마" };
    let dir = ensure_themes_dir(root)?;
    for n in 1..=9999 {
        // 번호를 붙일 때는 확장자 자리까지 남겨 이름을 줄인다(파일 이름 길이 제한).
        let file_name = if n == 1 { format!("{stem}{THEME_EXT}") } else { vault::numbered_name(stem, n, THEME_EXT) };
        let name = file_name[..file_name.len() - THEME_EXT.len()].to_string();
        if is_builtin(&name) || theme_taken(&dir, &name)? || file_name.len() > 255 {
            continue;
        }
        match create_new(&dir.join(file_name), bytes) {
            Ok(()) => return Ok(name),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "테마 이름이 모두 쓰였다"))
}

/// 가져올 파일을 읽는다. 한도보다 크면 `InvalidData`.
pub fn read_limited(path: &Path) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(THEME_MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > THEME_MAX_BYTES {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "테마 파일로 보기에 너무 크다"));
    }
    Ok(bytes)
}

/// `.c2kim/themes` 폴더. 없으면 만든다(`테마 폴더 열기`, 저장, 가져오기).
pub fn ensure_themes_dir(root: &Path) -> io::Result<PathBuf> {
    if let Some(dir) = themes_dir(root)? {
        return Ok(dir);
    }
    match fs::create_dir(ensure_dir(root)?.join(THEMES)) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    themes_dir(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
}

fn themes_dir(root: &Path) -> io::Result<Option<PathBuf>> {
    let Some(dir) = settings_dir(root)? else { return Ok(None) };
    let path = dir.join(THEMES);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() => Ok(Some(path)),
        Ok(_) => Err(io::Error::other("테마 폴더가 폴더가 아니거나 링크다")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// `이름.json`(확장자는 대소문자 무시)이면 이름.
fn theme_stem(file_name: &str) -> Option<&str> {
    let split = file_name.len().checked_sub(THEME_EXT.len())?;
    let (stem, ext) = (file_name.get(..split)?, file_name.get(split..)?);
    (ext.eq_ignore_ascii_case(THEME_EXT) && !stem.is_empty()).then_some(stem)
}

/// 내 테마로 쓸 수 있는 이름: 노트 이름 규칙(`/`·`..`·`.`으로 시작 등 금지)을 지키고 기본 제공 테마의 이름이 아니다.
fn is_theme_name(name: &str) -> bool {
    vault::valid_name(name) && !is_builtin(name)
}

fn is_builtin(name: &str) -> bool {
    BUILTIN_THEMES.iter().any(|b| b.eq_ignore_ascii_case(name))
}

/// `dir`에 같은 이름(NFC·대소문자 무시)의 테마 파일이 있는지.
fn theme_taken(dir: &Path, name: &str) -> io::Result<bool> {
    let key = vault::same_name_key(name);
    for entry in fs::read_dir(dir)? {
        let file_name = entry?.file_name();
        if theme_stem(&file_name.to_string_lossy()).is_some_and(|stem| vault::same_name_key(stem) == key) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 없는 파일로만 만든다(있는 테마를 덮어쓰지 않는다). 쓰다가 실패하면 만든 파일을 지운다.
fn create_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(path)?;
    let result = file.write_all(bytes).and_then(|()| file.sync_all());
    if result.is_err() {
        let _ = fs::remove_file(path);
    }
    result
}

/// `.c2kim` 폴더. 없으면 None. 폴더가 아니거나 링크면 오류다(그 안을 읽거나 쓰지 않는다).
fn settings_dir(root: &Path) -> io::Result<Option<PathBuf>> {
    let path = root.join(DIR);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() => Ok(Some(path)),
        Ok(_) => Err(io::Error::other(".c2kim이 폴더가 아니거나 링크다")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// `.c2kim` 폴더. 없으면 만든다.
pub(crate) fn ensure_dir(root: &Path) -> io::Result<PathBuf> {
    if let Some(dir) = settings_dir(root)? {
        return Ok(dir);
    }
    match fs::create_dir(root.join(DIR)) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
        _ => {}
    }
    settings_dir(root)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;
    use serde_json::json;

    fn set(path: &[&str], value: Value) -> Edit {
        Edit::Set { path: path.iter().map(|p| p.to_string()).collect(), value }
    }

    #[test]
    fn changing_one_value_keeps_unknown_and_odd_entries() {
        let t = TempDir::new();
        t.file(
            ".c2kim/settings.json",
            br#"{ "theme": "dark", "memo": "x", "overrides": { "editor.fontSize": "big", "zzz": 1 } }"#,
        );
        update_settings(t.path(), &[set(&["overrides", "color.accent"], json!("#d83c06"))]).unwrap();
        let saved = read_settings(t.path()).unwrap().unwrap();
        assert_eq!(
            Value::Object(saved),
            json!({
                "theme": "dark",
                "memo": "x",
                "overrides": { "editor.fontSize": "big", "zzz": 1, "color.accent": "#d83c06" }
            })
        );
    }

    #[test]
    fn reading_without_a_settings_folder_is_none_and_creates_nothing() {
        let t = TempDir::new();
        assert_eq!(read_settings(t.path()).unwrap(), None);
        assert!(!t.path().join(".c2kim").exists());
    }

    #[test]
    fn the_first_change_creates_an_indented_file_that_reads_back() {
        let t = TempDir::new();
        update_settings(t.path(), &[set(&["overrides", "editor.fontSize"], json!(20))]).unwrap();
        let text = fs::read_to_string(t.path().join(".c2kim/settings.json")).unwrap();
        assert_eq!(text, "{\n  \"overrides\": {\n    \"editor.fontSize\": 20\n  }\n}\n");
        let saved = read_settings(t.path()).unwrap().unwrap();
        assert_eq!(Value::Object(saved), json!({ "overrides": { "editor.fontSize": 20 } }));
    }

    #[test]
    fn removing_drops_only_that_entry_and_keeps_the_order() {
        let t = TempDir::new();
        t.file(
            ".c2kim/settings.json",
            br##"{"sidePosition":"right","theme":"dark","overrides":{"z":1,"color.accent":"#fff","a":2}}"##,
        );
        update_settings(
            t.path(),
            &[
                Edit::Remove { path: vec!["overrides".into(), "color.accent".into()] },
                Edit::Remove { path: vec!["overrides".into(), "없는 항목".into()] },
                set(&["theme"], json!("sand")),
            ],
        )
        .unwrap();
        let text = fs::read_to_string(t.path().join(".c2kim/settings.json")).unwrap();
        let keys: Vec<_> = ["sidePosition", "theme", "overrides", "\"z\"", "\"a\""].map(|k| text.find(k).unwrap()).into();
        assert!(keys.windows(2).all(|w| w[0] < w[1]), "순서가 바뀌었다: {text}");
        assert_eq!(
            Value::Object(read_settings(t.path()).unwrap().unwrap()),
            json!({ "sidePosition": "right", "theme": "sand", "overrides": { "z": 1, "a": 2 } })
        );
    }

    #[test]
    fn an_unreadable_file_is_an_error_and_only_reset_overwrites_it() {
        let t = TempDir::new();
        for broken in [&b"{ broken"[..], b"[1, 2]", b"\"text\""] {
            let path = t.file(".c2kim/settings.json", broken);
            assert_eq!(read_settings(t.path()).unwrap_err().kind(), io::ErrorKind::InvalidData);
            assert!(update_settings(t.path(), &[set(&["theme"], json!("dark"))]).is_err());
            assert_eq!(fs::read(&path).unwrap(), broken);
        }
        reset_settings(t.path(), &Map::new()).unwrap();
        assert_eq!(read_settings(t.path()).unwrap(), Some(Map::new()));
    }

    #[test]
    fn a_value_goes_under_an_odd_parent_by_replacing_it() {
        let t = TempDir::new();
        t.file(".c2kim/settings.json", br#"{"overrides": 5}"#);
        update_settings(t.path(), &[Edit::Remove { path: vec!["overrides".into(), "a".into()] }]).unwrap();
        assert_eq!(Value::Object(read_settings(t.path()).unwrap().unwrap()), json!({ "overrides": 5 }));
        update_settings(t.path(), &[set(&["overrides", "a"], json!(1))]).unwrap();
        assert_eq!(Value::Object(read_settings(t.path()).unwrap().unwrap()), json!({ "overrides": { "a": 1 } }));
    }

    #[test]
    fn opening_creates_the_file_from_the_given_settings_once() {
        let t = TempDir::new();
        let path = settings_file(t.path(), json!({ "theme": "dark" }).as_object().unwrap()).unwrap();
        assert_eq!(path, t.path().join(".c2kim/settings.json"));
        settings_file(t.path(), &Map::new()).unwrap();
        assert_eq!(Value::Object(read_settings(t.path()).unwrap().unwrap()), json!({ "theme": "dark" }));
    }

    fn theme_names(root: &Path) -> Vec<(String, bool)> {
        list_themes(root).unwrap().into_iter().map(|t| (t.name, t.theme.is_some())).collect()
    }

    #[test]
    fn themes_are_listed_by_name_and_unreadable_ones_keep_their_name() {
        let t = TempDir::new();
        assert!(list_themes(t.path()).unwrap().is_empty());
        assert!(!t.path().join(".c2kim").exists());
        t.file(".c2kim/themes/종이.json", br##"{"base":"light","values":{"color.surface":"#fdf6e3"}}"##);
        t.file(".c2kim/themes/Bold.JSON", b"{}");
        t.file(".c2kim/themes/깨짐.json", b"[1]");
        t.file(".c2kim/themes/Dark.json", b"{}");
        t.file(".c2kim/themes/.숨김.json", b"{}");
        t.file(".c2kim/themes/메모.txt", b"{}");
        t.dir(".c2kim/themes/폴더.json");
        assert_eq!(
            theme_names(t.path()),
            [("Bold".into(), true), ("깨짐".into(), false), ("종이".into(), true)]
        );
        let paper = list_themes(t.path()).unwrap().pop().unwrap();
        assert_eq!(Value::Object(paper.theme.unwrap()), json!({ "base": "light", "values": { "color.surface": "#fdf6e3" } }));
    }

    #[test]
    fn saving_refuses_builtin_and_taken_names_without_overwriting() {
        let t = TempDir::new();
        let theme = json!({ "base": "dark", "values": { "color.accent": "#d83c06" } });
        save_theme(t.path(), "내 테마", theme.as_object().unwrap()).unwrap();
        let text = fs::read_to_string(t.path().join(".c2kim/themes/내 테마.json")).unwrap();
        assert!(text.starts_with("{\n  \"base\": \"dark\""), "{text}");
        for (name, kind) in [
            ("내 테마", io::ErrorKind::AlreadyExists),
            ("SYSTEM", io::ErrorKind::AlreadyExists),
            ("sand", io::ErrorKind::AlreadyExists),
            ("../밖", io::ErrorKind::InvalidInput),
            ("..", io::ErrorKind::InvalidInput),
            (".숨김", io::ErrorKind::InvalidInput),
            ("", io::ErrorKind::InvalidInput),
        ] {
            assert_eq!(save_theme(t.path(), name, &Map::new()).unwrap_err().kind(), kind, "{name}");
        }
        t.file(".c2kim/themes/Paper.json", b"{}");
        assert_eq!(save_theme(t.path(), "paper", &Map::new()).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(t.path().join(".c2kim/themes/내 테마.json")).unwrap(), text);
        assert!(!t.path().join("밖.json").exists() && !t.path().join(".c2kim/밖.json").exists());
    }

    #[test]
    fn deleting_touches_only_that_theme_file() {
        let t = TempDir::new();
        t.file(".c2kim/themes/종이.json", b"{}");
        t.file(".c2kim/settings.json", b"{}");
        for name in ["../settings", "dark", "없음", ""] {
            assert!(delete_theme(t.path(), name).is_err(), "{name}");
        }
        assert!(t.path().join(".c2kim/settings.json").exists());
        delete_theme(t.path(), "종이").unwrap();
        assert!(theme_names(t.path()).is_empty());
    }

    #[test]
    fn importing_copies_the_bytes_and_numbers_taken_names() {
        let t = TempDir::new();
        let bytes = b"{ \"values\": { \"editor.fontSize\": 18 } }";
        assert_eq!(import_theme(t.path(), "종이", bytes).unwrap(), "종이");
        assert_eq!(import_theme(t.path(), "종이", bytes).unwrap(), "종이 2");
        assert_eq!(import_theme(t.path(), "Dark", b"{}").unwrap(), "Dark 2");
        assert_eq!(import_theme(t.path(), ".x", b"{}").unwrap(), "테마");
        assert_eq!(fs::read(t.path().join(".c2kim/themes/종이 2.json")).unwrap(), bytes);
        assert_eq!(import_theme(t.path(), "깨짐", b"not json").unwrap_err().kind(), io::ErrorKind::InvalidData);
        assert!(!t.path().join(".c2kim/themes/깨짐.json").exists());
    }

    #[test]
    fn a_long_name_is_shortened_to_fit_its_number_and_extension() {
        let t = TempDir::new();
        let stem = "a".repeat(250);
        assert_eq!(import_theme(t.path(), &stem, b"{}").unwrap(), stem);
        let second = import_theme(t.path(), &stem, b"{}").unwrap();
        assert_eq!(second, format!("{} 2", "a".repeat(248)));
        assert_eq!(format!("{second}.json").len(), 255);
        delete_theme(t.path(), &second).unwrap();
    }

    #[test]
    fn a_theme_listed_with_an_upper_case_extension_can_be_deleted() {
        let t = TempDir::new();
        t.file(".c2kim/themes/Bold.JSON", b"{}");
        assert_eq!(theme_names(t.path()), [("Bold".into(), true)]);
        delete_theme(t.path(), "Bold").unwrap();
        assert!(theme_names(t.path()).is_empty());
    }

    #[test]
    fn one_file_per_theme_name_prefers_the_lower_case_extension() {
        let names = ["Bold.JSON", "Bold.json", "Soft.Json", "Soft.JSON", "dark.json", "메모.txt"].map(String::from).to_vec();
        assert_eq!(
            pick_theme_files(names),
            [("Bold".to_string(), "Bold.json".to_string()), ("Soft".to_string(), "Soft.JSON".to_string())]
        );
    }

    #[test]
    fn opening_keeps_a_file_that_appeared_meanwhile() {
        let t = TempDir::new();
        t.file(".c2kim/settings.json", br#"{"theme":"sand"}"#);
        let path = t.path().join(".c2kim/settings.json");
        assert_eq!(create_settings(&path, &Map::new()).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(settings_file(t.path(), &Map::new()).unwrap(), path);
        assert_eq!(fs::read_to_string(&path).unwrap(), r#"{"theme":"sand"}"#);
        assert_eq!(fs::read_dir(t.path().join(".c2kim")).unwrap().count(), 1, "임시 파일이 남았다");
    }

    #[test]
    fn opening_refuses_a_settings_path_that_is_not_a_file() {
        let t = TempDir::new();
        t.dir(".c2kim/settings.json");
        assert!(settings_file(t.path(), &Map::new()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_settings_folder_or_file_is_not_followed() {
        let t = TempDir::new();
        t.file("outside/settings.json", br#"{"theme":"dark"}"#);
        t.dir("vault");
        std::os::unix::fs::symlink(t.path().join("outside"), t.path().join("vault/.c2kim")).unwrap();
        let vault = t.path().join("vault");
        assert!(read_settings(&vault).is_err());
        assert!(settings_file(&vault, &Map::new()).is_err());
        t.dir("other/.c2kim");
        std::os::unix::fs::symlink(t.path().join("outside/settings.json"), t.path().join("other/.c2kim/settings.json")).unwrap();
        assert!(settings_file(&t.path().join("other"), &Map::new()).is_err());
        assert!(update_settings(&vault, &[set(&["theme"], json!("light"))]).is_err());
        assert_eq!(fs::read_to_string(t.path().join("outside/settings.json")).unwrap(), r#"{"theme":"dark"}"#);
    }
}
