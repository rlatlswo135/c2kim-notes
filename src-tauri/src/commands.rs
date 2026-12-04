//! 화면이 부르는 Tauri 명령. 노트 폴더 위치만 정하고 파일 일은 `vault`가, 연결 일은 `github`·`repo`·`connection`이 한다.

use crate::connection::{self, Dirs, Root, Saved, keychain};
use crate::github::{self, GithubError, PollOutcome, REPO_NAME};
use crate::repo;
use crate::settings::{self, Edit};
use crate::vault::{self, FileFormat, NoteFile, TreeNode};
use crate::window;
use serde::Serialize;
use serde_json::{Map, Value};
use std::io;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError, RwLock};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

/// 노트 폴더. 정해지기 전(첫 실행 안내 중)에는 None이고 노트 파일 명령이 모두 실패한다(어떤 폴더도 만들거나 건드리지 않는다).
pub struct Vault(RwLock<Option<Root>>);

impl Vault {
    pub fn new(root: Option<Root>) -> Self {
        Vault(RwLock::new(root))
    }

    pub fn current(&self) -> Option<Root> {
        self.0.read().unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub fn set(&self, root: Option<Root>) {
        *self.0.write().unwrap_or_else(PoisonError::into_inner) = root;
    }

    fn root(&self) -> CommandResult<Root> {
        self.current().ok_or_else(|| CommandError::other("노트 폴더가 아직 정해지지 않았다"))
    }

    fn path(&self) -> CommandResult<PathBuf> {
        Ok(self.root()?.path)
    }
}

/// 화면이 받는 오류. 화면은 `kind`로 '같은 이름'과 그 밖의 실패를 가른다(`src/store/types.ts`의 `StoreErrorKind`).
#[derive(Debug, Serialize)]
pub struct CommandError {
    kind: &'static str,
    message: String,
}

impl From<io::Error> for CommandError {
    fn from(e: io::Error) -> Self {
        let kind = match e.kind() {
            io::ErrorKind::AlreadyExists => "exists",
            io::ErrorKind::InvalidInput => "invalid",
            _ => "other",
        };
        CommandError { kind, message: e.to_string() }
    }
}

impl CommandError {
    fn other(message: impl Into<String>) -> Self {
        CommandError { kind: "other", message: message.into() }
    }
}

impl From<GithubError> for CommandError {
    fn from(e: GithubError) -> Self {
        match e {
            // 계정에 공개 저장소가 이미 있다: 화면은 따로 알린다.
            GithubError::PublicRepo => CommandError { kind: "public", message: "공개 저장소가 이미 있다".into() },
            GithubError::Failed => CommandError::other("GitHub와 통신하지 못했다"),
        }
    }
}

type CommandResult<T> = Result<T, CommandError>;

/// 트리를 읽는다. 로컬 노트 폴더는 없으면 만들고 `시작하기.md`를 넣는다. 연결된 저장소 폴더는 만들지 않는다(사라졌으면 읽기 실패).
#[tauri::command]
pub async fn list_tree(vault: State<'_, Vault>) -> CommandResult<Vec<TreeNode>> {
    let root = vault.root()?;
    if root.create {
        vault::ensure_root(&root.path)?;
    }
    vault::list_tree(&root.path).map_err(CommandError::from)
}

#[tauri::command]
pub async fn read_note(vault: State<'_, Vault>, path: String) -> CommandResult<NoteFile> {
    vault::read_note(&vault.path()?, &path).map_err(CommandError::from)
}

#[tauri::command]
pub async fn write_note(
    vault: State<'_, Vault>,
    path: String,
    content: String,
    format: FileFormat,
) -> CommandResult<()> {
    vault::write_note(&vault.path()?, &path, &content, format).map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_note(vault: State<'_, Vault>, dir: String) -> CommandResult<String> {
    vault::create_note(&vault.path()?, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_folder(vault: State<'_, Vault>, dir: String) -> CommandResult<String> {
    vault::create_folder(&vault.path()?, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn rename_entry(vault: State<'_, Vault>, path: String, name: String) -> CommandResult<String> {
    vault::rename_entry(&vault.path()?, &path, &name).map_err(CommandError::from)
}

#[tauri::command]
pub async fn move_entry(vault: State<'_, Vault>, path: String, dir: String) -> CommandResult<String> {
    vault::move_entry(&vault.path()?, &path, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn list_trash(vault: State<'_, Vault>) -> CommandResult<Vec<TreeNode>> {
    vault::list_trash(&vault.path()?).map_err(CommandError::from)
}

#[tauri::command]
pub async fn trash_entry(vault: State<'_, Vault>, path: String) -> CommandResult<String> {
    vault::trash_entry(&vault.path()?, &path).map_err(CommandError::from)
}

#[tauri::command]
pub async fn restore_entry(vault: State<'_, Vault>, name: String, dir: String) -> CommandResult<String> {
    vault::restore_entry(&vault.path()?, &name, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn purge_entry(vault: State<'_, Vault>, name: String) -> CommandResult<()> {
    vault::purge_entry(&vault.path()?, &name).map_err(CommandError::from)
}

#[tauri::command]
pub async fn empty_trash(vault: State<'_, Vault>) -> CommandResult<()> {
    vault::empty_trash(&vault.path()?).map_err(CommandError::from)
}

/// 노트 폴더의 설정(`.c2kim/settings.json`). 없으면 None. 읽을 수 없으면(JSON 객체가 아님) 실패한다.
#[tauri::command]
pub async fn read_settings(vault: State<'_, Vault>) -> CommandResult<Option<Map<String, Value>>> {
    settings::read_settings(&vault.path()?).map_err(CommandError::from)
}

/// 설정 파일의 바뀐 자리만 고쳐 쓴다(처음이면 만든다). 읽을 수 없는 파일은 덮어쓰지 않고 실패한다.
#[tauri::command]
pub async fn update_settings(vault: State<'_, Vault>, edits: Vec<Edit>) -> CommandResult<()> {
    settings::update_settings(&vault.path()?, &edits).map_err(CommandError::from)
}

/// `기본값으로 다시 만들기`: 설정 파일을 `settings`로 덮어쓴다.
#[tauri::command]
pub async fn reset_settings(vault: State<'_, Vault>, settings: Map<String, Value>) -> CommandResult<()> {
    settings::reset_settings(&vault.path()?, &settings).map_err(CommandError::from)
}

/// 내 테마들(`.c2kim/themes`, 이름 순). 읽을 수 없는 테마는 값 없이 이름만 온다.
#[tauri::command]
pub async fn list_themes(vault: State<'_, Vault>) -> CommandResult<Vec<settings::ThemeFile>> {
    settings::list_themes(&vault.path()?).map_err(CommandError::from)
}

/// `지금 설정을 새 테마로 저장`. 같은 이름(기본 제공 테마의 이름 포함, 대소문자 무시)이면 `exists`이고 쓰지 않는다.
#[tauri::command]
pub async fn save_theme(vault: State<'_, Vault>, name: String, theme: Map<String, Value>) -> CommandResult<()> {
    settings::save_theme(&vault.path()?, &name, &theme).map_err(CommandError::from)
}

/// 테마 파일 하나를 지운다(`file`: 목록의 실제 파일 이름).
#[tauri::command]
pub async fn delete_theme(vault: State<'_, Vault>, file: String) -> CommandResult<()> {
    settings::delete_theme(&vault.path()?, &file).map_err(CommandError::from)
}

/// `테마 가져오기…`: 파일 고르기 창을 여기서 띄우고, 고른 파일이 테마(JSON 객체)면 `.c2kim/themes`로 복사해 그 이름을 돌려준다.
/// 고르지 않았으면 None. 경로는 화면과 주고받지 않는다: 화면이 아무 파일이나 노트 폴더(저장소)로 복사시킬 수 없다.
#[tauri::command]
pub async fn import_theme(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<Option<String>> {
    let root = vault.path()?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().add_filter("테마", &["json"]).blocking_pick_file()
    })
    .await
    .map_err(|_| CommandError::other("파일 고르기 창을 띄우지 못했다"))?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| CommandError::other(e.to_string()))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default().to_string();
    let bytes = settings::read_limited(&path)?;
    Ok(Some(settings::import_theme(&root, &stem, &bytes)?))
}

/// `settings.json 열기`: 이 Mac의 기본 편집기로 연다. 없으면 `settings`(지금 설정)로 만든 뒤 연다.
#[tauri::command]
pub async fn open_settings_file(app: AppHandle, vault: State<'_, Vault>, settings: Map<String, Value>) -> CommandResult<()> {
    let path = settings::settings_file(&vault.path()?, &settings)?;
    open_path(&app, path)
}

/// `테마 폴더 열기`: Finder에서 `.c2kim/themes`를 연다(없으면 만든 뒤).
#[tauri::command]
pub async fn open_themes_folder(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<()> {
    let path = settings::ensure_themes_dir(&vault.path()?)?;
    open_path(&app, path)
}

/// 노트 폴더 안의 정해진 경로만 연다(화면에는 임의 경로를 여는 권한이 없다).
fn open_path(app: &AppHandle, path: PathBuf) -> CommandResult<()> {
    let path = path.into_os_string().into_string().map_err(|_| CommandError::other("경로가 글자가 아니다"))?;
    app.opener().open_path(path, None::<&str>).map_err(|e| CommandError::other(e.to_string()))
}

/// 연결 진행 상태. 로그인 중 받은 토큰은 여기에만 두고 화면에는 결과만 준다.
pub struct Connect {
    pub dirs: Dirs,
    login: Mutex<Login>,
}

/// 진행 중인 로그인. `attempt`는 로그인을 시작하거나 취소할 때마다 는다: 앞선 로그인에서 늦게 온 응답(승인 포함)은 버린다.
#[derive(Default)]
struct Login {
    attempt: u64,
    /// 저장소 준비가 진행 중이다. 준비는 한 번에 하나다.
    preparing: bool,
    device_code: Option<String>,
    verification_uri: Option<String>,
    token: Option<String>,
}

impl Connect {
    pub fn new(dirs: Dirs) -> Self {
        Connect { dirs, login: Mutex::new(Login::default()) }
    }

    fn login(&self) -> std::sync::MutexGuard<'_, Login> {
        self.login.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 진행 중인 로그인을 끝낸다(받은 토큰도 버린다). 진행 중인 준비는 끝나도 연결을 확정하지 못한다.
    fn reset(&self) {
        self.login().reset();
    }
}

impl Login {
    fn reset(&mut self) {
        *self = Login { attempt: self.attempt + 1, preparing: self.preparing, ..Login::default() };
    }
}

/// 지금 노트 폴더가 정해졌는지: 안내(`onboarding`), GitHub에 연결됨(`github`), 이 Mac에만(`local`).
#[tauri::command]
pub fn connection_status(vault: State<'_, Vault>) -> &'static str {
    match vault.current() {
        None => "onboarding",
        Some(Root { login: Some(_), .. }) => "github",
        Some(_) => "local",
    }
}

/// `다음에`로 안내를 끝낸다: 로컬 노트 폴더를 쓰고 그렇게 남긴다. GitHub와는 통신하지 않는다.
#[tauri::command]
pub fn use_local(connect: State<'_, Connect>, vault: State<'_, Vault>) -> CommandResult<()> {
    // 연결 상태 바꾸기(로그인 무효화 → 연결 정보 → 노트 폴더)는 로그인 상태를 잡은 채 한다: 준비 확정·해제와 엇갈리지 않는다.
    let mut login = connect.login();
    connection::save(&connect.dirs.config, &Saved::Local)?;
    login.reset();
    vault.set(Some(Root { path: connect.dirs.local_folder(), create: true, login: None }));
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginCode {
    attempt: u64,
    user_code: String,
    /// 기다리기 요청 사이의 최소 간격(초).
    interval: u64,
    expires_in: u64,
}

/// 로그인을 시작한다: 기기 코드를 받고 브라우저에서 GitHub의 코드 입력 페이지를 연다. 앞선 로그인은 버린다.
#[tauri::command]
pub async fn auth_start(app: AppHandle, connect: State<'_, Connect>) -> CommandResult<LoginCode> {
    let attempt = {
        let mut login = connect.login();
        login.reset();
        login.attempt
    };
    let code = tauri::async_runtime::spawn_blocking(github::request_device_code)
        .await
        .map_err(|_| CommandError::other("기기 코드를 받지 못했다"))??;
    {
        let mut login = connect.login();
        if login.attempt != attempt {
            return Err(CommandError::other("취소된 로그인"));
        }
        login.device_code = Some(code.device_code);
        login.verification_uri = Some(code.verification_uri.clone());
    }
    // 열리지 않아도 화면의 `GitHub 열기`로 다시 열 수 있다.
    let _ = app.opener().open_url(&code.verification_uri, None::<&str>);
    Ok(LoginCode { attempt, user_code: code.user_code, interval: code.interval, expires_in: code.expires_in })
}

/// `GitHub 열기`: 진행 중인 로그인의 코드 입력 페이지를 다시 연다.
#[tauri::command]
pub fn open_login_page(app: AppHandle, connect: State<'_, Connect>) -> CommandResult<()> {
    let uri = connect.login().verification_uri.clone().ok_or_else(|| CommandError::other("진행 중인 로그인이 없다"))?;
    app.opener().open_url(uri, None::<&str>).map_err(|e| CommandError::other(e.to_string()))
}

/// 기다리기 한 번의 결과. `stale`은 그사이 취소되거나 새 로그인이 시작된 것이다(화면은 버린다).
#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Poll {
    Pending,
    SlowDown { interval: Option<u64> },
    Denied,
    Expired,
    Approved,
    Failed,
    Stale,
}

/// 승인됐는지 한 번 묻는다. 승인되면 토큰은 여기에 남고 화면에는 `approved`만 간다.
#[tauri::command]
pub async fn auth_poll(connect: State<'_, Connect>, attempt: u64) -> CommandResult<Poll> {
    let device_code = {
        let login = connect.login();
        match (&login.device_code, login.attempt == attempt) {
            (Some(code), true) => code.clone(),
            _ => return Ok(Poll::Stale),
        }
    };
    let outcome = tauri::async_runtime::spawn_blocking(move || github::poll_token(&device_code))
        .await
        .unwrap_or(PollOutcome::Failed);
    let mut login = connect.login();
    if login.attempt != attempt {
        return Ok(Poll::Stale);
    }
    Ok(match outcome {
        PollOutcome::Pending => Poll::Pending,
        PollOutcome::SlowDown(interval) => Poll::SlowDown { interval },
        PollOutcome::Denied => Poll::Denied,
        PollOutcome::Expired => Poll::Expired,
        PollOutcome::Failed => Poll::Failed,
        PollOutcome::Token(token) => {
            login.token = Some(token);
            Poll::Approved
        }
    })
}

/// `취소`: 기다리기를 멈추고 받은 로그인 정보를 버린다. 그 뒤에 오는 응답은 모두 버린다.
#[tauri::command]
pub fn auth_cancel(connect: State<'_, Connect>) {
    connect.reset();
}

/// 승인된 로그인으로 노트 저장소를 준비한다: 계정 조회 → 저장소 찾기·만들기 → 내려받기(빈 저장소면 첫 커밋 푸시) →
/// 키체인에 토큰 → 연결 정보. 키체인에 넣지 못하면 연결 정보를 쓰지 않는다. 실패하면 로그인은 그대로라 다시 시도할 수 있다.
/// 준비는 한 번에 하나이고, 끝났을 때 그 로그인이 여전히 지금 차례일 때만 연결을 확정한다(그사이 취소·새 로그인·`다음에`면 버린다).
#[tauri::command]
pub async fn prepare_repo(connect: State<'_, Connect>, vault: State<'_, Vault>, attempt: u64) -> CommandResult<()> {
    let token = {
        let mut login = connect.login();
        if login.preparing {
            return Err(CommandError::other("저장소를 이미 준비하는 중이다"));
        }
        let token = match (&login.token, login.attempt == attempt) {
            (Some(token), true) => token.clone(),
            _ => return Err(CommandError::other("승인된 로그인이 없다")),
        };
        login.preparing = true;
        token
    };
    let dirs = connect.dirs.clone();
    let worker_token = token.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || -> Result<(String, PathBuf), GithubError> {
        let token = worker_token;
        let account = github::account(&token)?;
        github::ensure_repo(&token, &account)?;
        let folder = repo::prepare(&repo::Target {
            base: &dirs.notes,
            login: &account.login,
            name: REPO_NAME,
            url: &account.repo_url(),
            token: &token,
            email: &account.noreply_email(),
        })
        .map_err(|_| GithubError::Failed)?;
        Ok((account.login, folder))
    })
    .await;
    let mut login = connect.login();
    login.preparing = false;
    let (account, folder) = prepared.map_err(|_| CommandError::other("저장소를 준비하지 못했다"))??;
    // 확정: 차례를 확인하고, 키체인 → 연결 정보 → 노트 폴더 순서. 로그인 상태를 잡은 채 해서 취소와 엇갈리지 않는다.
    if login.attempt != attempt {
        return Err(CommandError::other("취소된 로그인"));
    }
    // 연결 정보를 쓰지 못하면 키체인도 되돌린다(성공한 연결만 남긴다). 그 계정의 앞선 토큰이 있었으면 그것으로.
    // 앞선 토큰을 읽지 못하면(없음이 아니라 읽지 못함) 되돌릴 수 없으므로 바꾸지 않고 실패한다.
    let previous = keychain::read(&account).map_err(|_| CommandError::other("키체인의 기존 토큰을 읽지 못해 바꾸지 않는다"))?;
    keychain::store(&account, &token).map_err(|_| CommandError::other("키체인에 넣지 못했다"))?;
    if let Err(e) = connection::save(&connect.dirs.config, &Saved::Github { login: account.clone(), folder: folder.clone() }) {
        let restored = match previous {
            Some(old) => keychain::store(&account, &old),
            None => keychain::delete(&account),
        };
        return Err(match restored {
            Ok(()) => e.into(),
            Err(_) => CommandError::other("연결 정보를 쓰지 못했고 키체인도 되돌리지 못했다"),
        });
    }
    *login = Login { attempt: login.attempt + 1, ..Login::default() };
    vault.set(Some(Root { path: folder, create: false, login: Some(account) }));
    Ok(())
}

/// `시작하기`: 안내를 끝내고 창을 노트 창 크기로 키운다(연결돼 있으면 `연결 해제…`를 켠다).
#[tauri::command]
pub fn start_notes(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<()> {
    let root = vault.root()?;
    // 창을 맞추지 못해도 노트 폴더는 이미 정해졌다: 화면은 노트 화면으로 간다(상태와 화면을 어긋나게 하지 않는다).
    let _ = window::apply(&app, window::Mode::Notes { connected: root.login.is_some() });
    Ok(())
}

/// 연결 해제: 키체인의 토큰(지우지 못해도 계속)과 연결 정보를 지우고 노트 폴더를 정해지지 않은 상태로 둔다.
/// 창은 안내 창 크기로 돌아가고 `연결 해제…`는 흐려진다. 노트 폴더와 GitHub 쪽 승인은 그대로 둔다. 열린 노트 저장은 화면이 먼저 한다.
#[tauri::command]
pub fn disconnect(app: AppHandle, connect: State<'_, Connect>, vault: State<'_, Vault>) -> CommandResult<()> {
    // 로그인 상태를 잡은 채 한다(준비 확정·`다음에`와 엇갈리지 않는다). 연결 정보부터 지운다: 지우지 못하면 아무것도 바꾸지 않는다.
    let mut login = connect.login();
    connection::clear(&connect.dirs.config)?;
    if let Some(Root { login: Some(account), .. }) = vault.current() {
        let _ = keychain::delete(&account);
    }
    login.reset();
    vault.set(None);
    drop(login);
    // 창을 맞추지 못해도 해제는 끝났다: 화면은 안내로 간다.
    let _ = window::apply(&app, window::Mode::Onboarding);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_commands_have_no_folder_until_one_is_set() {
        let vault = Vault::new(None);
        assert_eq!(vault.path().unwrap_err().kind, "other");
        let root = Root { path: PathBuf::from("/notes"), create: true, login: None };
        vault.set(Some(root.clone()));
        assert_eq!(vault.root().unwrap(), root);
        vault.set(None);
        assert!(vault.root().is_err());
    }
}
