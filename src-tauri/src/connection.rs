//! 연결 정보와 노트 폴더 정하기. 연결 정보(계정 이름, 노트 폴더, 로컬로 쓰기)는 앱 설정 폴더의 파일에,
//! 로그인 토큰은 macOS 키체인에 둔다. 파일에 토큰을 쓰지 않는다.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const CONNECTION_FILE: &str = "connection.json";
/// `다음에`로 쓰는 로컬 노트 폴더 이름. GitHub 계정 이름에는 `_`가 들어갈 수 없어 계정 폴더와 겹치지 않는다.
const LOCAL_FOLDER: &str = "_local";

/// 남겨 둔 연결 정보.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "lowercase")]
pub enum Saved {
    /// GitHub에 연결했다. 노트 폴더는 그 저장소를 내려받은 곳이다.
    Github { login: String, folder: PathBuf },
    /// `다음에`로 이 Mac에만 보관한다.
    Local,
    /// 로그아웃했다: 그 노트 폴더(쓰던 저장소 폴더)를 연결 없이 계속 쓴다. 폴더가 없어져도 만들지 않는다.
    Folder { folder: PathBuf },
}

/// 앱이 쓰는 폴더들.
#[derive(Debug, Clone)]
pub struct Dirs {
    /// 앱 설정 폴더(연결 정보 파일이 있는 곳).
    pub config: PathBuf,
    /// `~/Documents/C2Kim Notes`.
    pub notes: PathBuf,
}

impl Dirs {
    pub fn local_folder(&self) -> PathBuf {
        self.notes.join(LOCAL_FOLDER)
    }
}

/// 정해진 노트 폴더. `create`면 로컬 폴더라서 없으면 만들고 `시작하기.md`를 넣는다(연결된 저장소 폴더는 만들지 않는다).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Root {
    pub path: PathBuf,
    pub create: bool,
    /// 연결된 계정. 로컬이면 None.
    pub login: Option<String>,
}

/// 남겨 둔 연결 정보. 없거나 읽지 못하면 None.
pub fn load(config: &Path) -> Option<Saved> {
    serde_json::from_slice(&fs::read(config.join(CONNECTION_FILE)).ok()?).ok()
}

/// 연결 정보를 쓴다. 다 쓴 임시 파일을 바꿔 넣어 쓰다가 실패해도 이전 파일이 남는다.
pub fn save(config: &Path, saved: &Saved) -> io::Result<()> {
    fs::create_dir_all(config)?;
    let tmp = config.join(format!(".{CONNECTION_FILE}.saving"));
    let mut file = fs::File::create(&tmp)?;
    file.write_all(&serde_json::to_vec_pretty(saved).map_err(io::Error::other)?)?;
    file.sync_all()?;
    fs::rename(&tmp, config.join(CONNECTION_FILE))
}

pub fn clear(config: &Path) -> io::Result<()> {
    match fs::remove_file(config.join(CONNECTION_FILE)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// 앱을 열 때 노트 폴더를 정한다. 네트워크는 쓰지 않는다. 남겨 둔 노트 폴더가 없으면 정해지지 않은 것(None, 안내를 소개부터)으로
/// 본다(로컬 폴더만 만든다). 연결 정보는 있는데 토큰을 읽지 못하면(`has_token`) 같은 폴더를 연결 없이 연다(로그아웃한 것과 같다).
pub fn resolve(dirs: &Dirs, has_token: impl Fn(&str) -> bool) -> Option<Root> {
    match load(&dirs.config)? {
        Saved::Github { login, folder } => {
            let login = has_token(&login).then_some(login);
            folder.is_dir().then_some(Root { path: folder, create: false, login })
        }
        Saved::Folder { folder } => folder.is_dir().then_some(Root { path: folder, create: false, login: None }),
        Saved::Local => Some(Root { path: dirs.local_folder(), create: true, login: None }),
    }
}

/// macOS 키체인의 로그인 토큰(서비스 이름 + 계정 이름). 그 밖의 플랫폼은 지원하지 않는다(story.md 제외 범위).
pub mod keychain {
    use std::io;

    #[cfg(target_os = "macos")]
    const SERVICE: &str = "com.c2kim.notes.github";

    #[cfg(target_os = "macos")]
    pub fn store(login: &str, token: &str) -> io::Result<()> {
        security_framework::passwords::set_generic_password(SERVICE, login, token.as_bytes()).map_err(io::Error::other)
    }

    /// 항목이 없으면 `Ok(None)`. 그 밖에 읽지 못한 것(접근 거부, 값이 글자가 아님)은 오류다.
    #[cfg(target_os = "macos")]
    pub fn read(login: &str) -> io::Result<Option<String>> {
        /// macOS `errSecItemNotFound`.
        const ITEM_NOT_FOUND: i32 = -25300;
        match security_framework::passwords::get_generic_password(SERVICE, login) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(io::Error::other),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
            Err(e) => Err(io::Error::other(e)),
        }
    }

    #[cfg(target_os = "macos")]
    pub fn delete(login: &str) -> io::Result<()> {
        security_framework::passwords::delete_generic_password(SERVICE, login).map_err(io::Error::other)
    }

    #[cfg(not(target_os = "macos"))]
    fn unsupported() -> io::Error {
        io::Error::new(io::ErrorKind::Unsupported, "이 플랫폼에는 토큰 보관을 아직 지원하지 않는다")
    }

    #[cfg(not(target_os = "macos"))]
    pub fn store(_: &str, _: &str) -> io::Result<()> {
        Err(unsupported())
    }

    #[cfg(not(target_os = "macos"))]
    pub fn read(_: &str) -> io::Result<Option<String>> {
        Err(unsupported())
    }

    #[cfg(not(target_os = "macos"))]
    pub fn delete(_: &str) -> io::Result<()> {
        Err(unsupported())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;

    fn dirs(t: &TempDir) -> Dirs {
        Dirs { config: t.path().join("config"), notes: t.path().join("C2Kim Notes") }
    }

    #[test]
    fn nothing_saved_means_the_onboarding_shows() {
        let t = TempDir::new();
        assert_eq!(resolve(&dirs(&t), |_| true), None);
        t.file("config/connection.json", b"{ broken");
        assert_eq!(resolve(&dirs(&t), |_| true), None);
    }

    #[test]
    fn local_mode_uses_the_local_folder_and_may_create_it() {
        let t = TempDir::new();
        save(&dirs(&t).config, &Saved::Local).unwrap();
        let root = resolve(&dirs(&t), |_| false).unwrap();
        assert_eq!(root, Root { path: t.path().join("C2Kim Notes/_local"), create: true, login: None });
    }

    #[test]
    fn a_connection_needs_its_folder() {
        let t = TempDir::new();
        let folder = t.path().join("C2Kim Notes/octocat/vaults-test");
        save(&dirs(&t).config, &Saved::Github { login: "octocat".into(), folder: folder.clone() }).unwrap();

        // 폴더가 없으면 정해지지 않았다(만들지 않는다).
        assert_eq!(resolve(&dirs(&t), |_| true), None);
        assert!(!folder.exists());

        t.dir("C2Kim Notes/octocat/vaults-test");
        assert_eq!(
            resolve(&dirs(&t), |login| login == "octocat"),
            Some(Root { path: folder, create: false, login: Some("octocat".into()) })
        );
    }

    #[test]
    fn without_its_token_a_connection_opens_the_same_folder_signed_out() {
        let t = TempDir::new();
        let folder = t.path().join("C2Kim Notes/octocat/vaults-test");
        save(&dirs(&t).config, &Saved::Github { login: "octocat".into(), folder: folder.clone() }).unwrap();
        t.dir("C2Kim Notes/octocat/vaults-test");
        assert_eq!(resolve(&dirs(&t), |_| false), Some(Root { path: folder, create: false, login: None }));
    }

    #[test]
    fn a_signed_out_folder_opens_without_a_connection_and_is_never_created() {
        let t = TempDir::new();
        let folder = t.path().join("C2Kim Notes/octocat/vaults-test");
        save(&dirs(&t).config, &Saved::Folder { folder: folder.clone() }).unwrap();
        assert_eq!(resolve(&dirs(&t), |_| true), None);
        assert!(!folder.exists());

        // 토큰이 남아 있어도 연결 없이 연다.
        t.dir("C2Kim Notes/octocat/vaults-test");
        assert_eq!(resolve(&dirs(&t), |_| true), Some(Root { path: folder.clone(), create: false, login: None }));

        // 파일 모양: 옛 모양(`github`·`local`)과 나란히 읽힌다.
        let text = fs::read_to_string(dirs(&t).config.join("connection.json")).unwrap();
        assert!(text.contains("\"mode\": \"folder\""));
        t.file("config/connection.json", br#"{"mode":"github","login":"octocat","folder":"/x"}"#);
        assert_eq!(load(&dirs(&t).config), Some(Saved::Github { login: "octocat".into(), folder: "/x".into() }));
    }

    #[test]
    fn the_saved_file_holds_no_token_and_clearing_forgets_the_connection() {
        let t = TempDir::new();
        let d = dirs(&t);
        save(&d.config, &Saved::Github { login: "octocat".into(), folder: t.path().join("f") }).unwrap();
        let text = fs::read_to_string(d.config.join("connection.json")).unwrap();
        assert!(text.contains("octocat") && !text.contains("token"));
        clear(&d.config).unwrap();
        clear(&d.config).unwrap();
        assert_eq!(load(&d.config), None);
    }
}
