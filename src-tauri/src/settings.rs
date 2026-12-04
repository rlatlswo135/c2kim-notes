//! 노트 폴더의 설정·테마 파일(`.c2kim`). 화면이 값을 검사하고, 여기는 파일을 읽고 고쳐 쓴다.
//! `.c2kim`은 `.`으로 시작해 노트 목록과 노트 명령에는 보이지 않고, 저장소에는 함께 올라간다.

use crate::vault;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::fs;
use std::io;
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

/// 설정 파일의 경로. 없으면 `settings`로 만든다(`settings.json 열기`).
pub fn settings_file(root: &Path, settings: &Map<String, Value>) -> io::Result<PathBuf> {
    let path = ensure_dir(root)?.join(SETTINGS_FILE);
    if fs::symlink_metadata(&path).is_err() {
        write_settings(root, settings)?;
    }
    Ok(path)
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

    #[cfg(unix)]
    #[test]
    fn a_linked_settings_folder_or_file_is_not_followed() {
        let t = TempDir::new();
        t.file("outside/settings.json", br#"{"theme":"dark"}"#);
        t.dir("vault");
        std::os::unix::fs::symlink(t.path().join("outside"), t.path().join("vault/.c2kim")).unwrap();
        let vault = t.path().join("vault");
        assert!(read_settings(&vault).is_err());
        assert!(update_settings(&vault, &[set(&["theme"], json!("light"))]).is_err());
        assert_eq!(fs::read_to_string(t.path().join("outside/settings.json")).unwrap(), r#"{"theme":"dark"}"#);
    }
}
