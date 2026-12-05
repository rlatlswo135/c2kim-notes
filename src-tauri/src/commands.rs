//! 화면이 부르는 Tauri 명령. 노트 폴더 위치만 정하고 파일 일은 `vault`가, 연결 일은 `github`·`repo`·`connection`이 한다.

use crate::attachments::{self, ImageError};
use crate::connection::{self, Dirs, Root, Saved, keychain};
use crate::github::{self, GithubError, PollOutcome, REPO_NAME};
use crate::merge;
use crate::repo;
use crate::search::{self, SearchResult};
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

impl From<ImageError> for CommandError {
    fn from(e: ImageError) -> Self {
        match e {
            // 화면은 이 둘을 알림 문구로 가른다(story.md 범위 6).
            ImageError::Type => CommandError { kind: "imageType", message: "받지 않는 그림 종류".into() },
            ImageError::Size => CommandError { kind: "imageSize", message: "10MB보다 큰 그림".into() },
            ImageError::Io(e) => e.into(),
        }
    }
}

impl CommandError {
    fn other(message: impl Into<String>) -> Self {
        CommandError { kind: "other", message: message.into() }
    }

    /// 합치기가 실패했고 되돌리기까지 실패했다(저장소 폴더가 합치기 전과 같지 않을 수 있다). 화면은 다시 시도를 내지 않는다.
    fn undo_failed() -> Self {
        CommandError { kind: "undo", message: "노트를 합치지 못했고 되돌리지도 못했다".into() }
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

/// 목록 위 검색창: 보이는 노트의 이름과 본문에서 찾는다.
#[tauri::command]
pub async fn search_notes(vault: State<'_, Vault>, query: String) -> CommandResult<SearchResult> {
    search::search_notes(&vault.path()?, &query).map_err(CommandError::from)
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

/// 노트 폴더의 설정(`.mindleaf/settings.json`). 없으면 None. 읽을 수 없으면(JSON 객체가 아님) 실패한다.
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

/// 내 테마들(`.mindleaf/themes`, 이름 순). 읽을 수 없는 테마는 값 없이 이름만 온다.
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

/// `테마 가져오기…`: 파일 고르기 창을 여기서 띄우고, 고른 파일이 테마(JSON 객체)면 `.mindleaf/themes`로 복사해 그 이름을 돌려준다.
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

/// 붙여넣기·끌어다 놓기: 원래 바이트 그대로 받은 그림을 `.attachments`에 저장하고 노트에 적을 경로(`/.attachments/…`)를 돌려준다.
#[tauri::command]
pub async fn save_image(vault: State<'_, Vault>, request: tauri::ipc::Request<'_>) -> CommandResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(CommandError::other("그림 바이트가 아니다"));
    };
    Ok(attachments::save(&vault.path()?, bytes)?)
}

/// 본문의 그림 줄: 노트 폴더 기준 경로의 그림을 원래 바이트 그대로 돌려준다(검사는 `attachments::read`).
#[tauri::command]
pub async fn read_image(vault: State<'_, Vault>, path: String) -> CommandResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(attachments::read(&vault.path()?, &path)?))
}

/// 슬래시 메뉴의 `이미지`: 파일 고르기 창을 여기서 띄우고, 고른 파일을 저장과 같은 검사로 넣어 그 경로를 돌려준다. 고르지 않았으면 None.
/// 고른 파일의 경로는 화면과 주고받지 않는다(`import_theme`과 같다).
#[tauri::command]
pub async fn pick_image(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<Option<String>> {
    let root = vault.path()?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().add_filter("이미지", &["png", "jpg", "jpeg", "gif", "webp"]).blocking_pick_file()
    })
    .await
    .map_err(|_| CommandError::other("파일 고르기 창을 띄우지 못했다"))?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| CommandError::other(e.to_string()))?;
    Ok(Some(attachments::save_file(&root, &path)?))
}

/// `settings.json 열기`: 이 Mac의 기본 편집기로 연다. 없으면 `settings`(지금 설정)로 만든 뒤 연다.
#[tauri::command]
pub async fn open_settings_file(app: AppHandle, vault: State<'_, Vault>, settings: Map<String, Value>) -> CommandResult<()> {
    let path = settings::settings_file(&vault.path()?, &settings)?;
    open_path(&app, path)
}

/// `테마 폴더 열기`: Finder에서 `.mindleaf/themes`를 연다(없으면 만든 뒤).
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
    /// 저장소 준비나 연결(합치기)이 진행 중이다. 한 번에 하나다.
    busy: bool,
    device_code: Option<String>,
    verification_uri: Option<String>,
    token: Option<String>,
    /// 준비를 마치고 연결(합칠지 묻기 → 확정)을 기다리는 저장소.
    prepared: Option<Prepared>,
}

#[derive(Clone)]
struct Prepared {
    login: String,
    email: String,
    url: String,
    folder: PathBuf,
}

impl Prepared {
    fn target<'a>(&'a self, base: &'a std::path::Path, token: &'a str) -> repo::Target<'a> {
        repo::Target { base, login: &self.login, name: REPO_NAME, url: &self.url, token, email: &self.email }
    }
}

impl Connect {
    pub fn new(dirs: Dirs) -> Self {
        Connect { dirs, login: Mutex::new(Login::default()) }
    }

    fn login(&self) -> std::sync::MutexGuard<'_, Login> {
        self.login.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// 진행 중인 로그인을 끝낸다(받은 토큰과 준비한 저장소도 버린다). 진행 중인 준비·연결은 끝나도 연결을 확정하지 못한다.
    fn reset(&self) {
        self.login().reset();
    }
}

impl Login {
    fn reset(&mut self) {
        *self = Login { attempt: self.attempt + 1, busy: self.busy, ..Login::default() };
    }
}

/// 지금 노트 폴더가 정해졌는지: 안내(`onboarding`), GitHub에 연결됨(`github`), 연결 없이 이 Mac에만(`local`).
#[tauri::command]
pub fn connection_status(vault: State<'_, Vault>) -> &'static str {
    match vault.current() {
        None => "onboarding",
        Some(Root { login: Some(_), .. }) => "github",
        Some(_) => "local",
    }
}

/// 설정 창의 `GitHub` 묶음에 보이는 연결 상태. `folder`는 문서 폴더 기준으로 보인다(`문서/Mindleaf/계정/mindleaf-notes`).
#[derive(Serialize)]
pub struct ConnectionInfo {
    login: Option<String>,
    folder: String,
}

#[tauri::command]
pub fn connection_info(connect: State<'_, Connect>, vault: State<'_, Vault>) -> CommandResult<ConnectionInfo> {
    let root = vault.root()?;
    Ok(ConnectionInfo { folder: shown_folder(&connect.dirs, &root.path), login: root.login })
}

/// 노트 폴더를 사람이 읽는 모양으로: `Mindleaf` 아래면 `문서/Mindleaf/…`, 아니면 전체 경로.
fn shown_folder(dirs: &Dirs, path: &std::path::Path) -> String {
    match (dirs.notes.file_name(), path.strip_prefix(&dirs.notes)) {
        (Some(notes), Ok(rel)) => {
            let rel = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
            let notes = notes.to_string_lossy();
            if rel.is_empty() { format!("문서/{notes}") } else { format!("문서/{notes}/{rel}") }
        }
        _ => path.to_string_lossy().into_owned(),
    }
}

/// `GitHub에서 보기`: 연결된 계정의 노트 저장소 페이지(`https://github.com/<계정>/mindleaf-notes`)만 연다.
#[tauri::command]
pub fn open_repo_page(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<()> {
    let login = vault.root()?.login.ok_or_else(|| CommandError::other("연결돼 있지 않다"))?;
    app.opener()
        .open_url(format!("https://github.com/{login}/{REPO_NAME}"), None::<&str>)
        .map_err(|e| CommandError::other(e.to_string()))
}

/// `Finder에서 보기`: 지금 노트 폴더만 연다.
#[tauri::command]
pub fn open_notes_folder(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<()> {
    open_path(&app, vault.path()?)
}

/// `다음에`로 안내를 끝낸다: 로컬 노트 폴더를 쓰고 그렇게 남긴다. GitHub와는 통신하지 않는다.
#[tauri::command]
pub fn use_local(connect: State<'_, Connect>, vault: State<'_, Vault>) -> CommandResult<()> {
    // 연결 상태 바꾸기(로그인 무효화 → 연결 정보 → 노트 폴더)는 로그인 상태를 잡은 채 한다: 연결 확정·로그아웃과 엇갈리지 않는다.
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

/// `취소`: 기다리기를 멈추고 받은 로그인 정보와 준비한 저장소를 버린다. 그 뒤에 오는 응답은 모두 버린다.
#[tauri::command]
pub fn auth_cancel(connect: State<'_, Connect>) {
    connect.reset();
}

/// 준비한 저장소와 지금 노트 폴더. `same`: 지금 노트 폴더가 바로 그 저장소 폴더다(같은 계정으로 다시 연결).
/// `local_notes`: 지금 노트 폴더에서 쓰던 노트 수, `repo_notes`: 저장소 폴더의 노트 수(둘 다 처음 그대로의 `시작하기`는 세지 않는다).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedRepo {
    same: bool,
    local_notes: usize,
    repo_notes: usize,
}

/// 승인된 로그인으로 노트 저장소를 준비한다: 계정 조회 → 저장소 찾기·만들기 → 내려받기(빈 저장소면 첫 커밋 푸시) → 노트 수 세기.
/// 연결은 아직 확정하지 않는다(`connect_repo`). 실패하면 로그인은 그대로라 다시 시도할 수 있다.
/// 준비는 한 번에 하나이고, 끝났을 때 그 로그인이 여전히 지금 차례일 때만 준비한 저장소를 남긴다.
#[tauri::command]
pub async fn prepare_repo(connect: State<'_, Connect>, vault: State<'_, Vault>, attempt: u64) -> CommandResult<PreparedRepo> {
    let token = {
        let mut login = connect.login();
        if login.busy {
            return Err(CommandError::other("저장소를 이미 준비하는 중이다"));
        }
        let token = match (&login.token, login.attempt == attempt) {
            (Some(token), true) => token.clone(),
            _ => return Err(CommandError::other("승인된 로그인이 없다")),
        };
        login.busy = true;
        token
    };
    let dirs = connect.dirs.clone();
    let current = vault.current().map(|root| root.path);
    let prepared = tauri::async_runtime::spawn_blocking(move || -> Result<(Prepared, PreparedRepo), GithubError> {
        let account = github::account(&token)?;
        github::ensure_repo(&token, &account)?;
        let (login, email, url) = (account.login.clone(), account.noreply_email(), account.repo_url());
        let target = repo::Target { base: &dirs.notes, login: &login, name: REPO_NAME, url: &url, token: &token, email: &email };
        let folder = repo::prepare(&target).map_err(|_| GithubError::Failed)?;
        let same = current.as_ref().is_some_and(|path| same_folder(path, &folder));
        let local_notes = match &current {
            Some(path) if !same => merge::count_notes(path).map_err(|_| GithubError::Failed)?,
            _ => 0,
        };
        let repo_notes = merge::count_notes(&folder).map_err(|_| GithubError::Failed)?;
        Ok((Prepared { login, email, url, folder }, PreparedRepo { same, local_notes, repo_notes }))
    })
    .await;
    let mut login = connect.login();
    login.busy = false;
    let (prepared, result) = prepared.map_err(|_| CommandError::other("저장소를 준비하지 못했다"))??;
    if login.attempt != attempt {
        return Err(CommandError::other("취소된 로그인"));
    }
    login.prepared = Some(prepared);
    Ok(result)
}

fn same_folder(a: &std::path::Path, b: &std::path::Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// 연결한 결과. `push_failed`: 합친 노트의 커밋을 GitHub에 올리지 못했다(연결은 됐다).
/// 실패의 `kind`: `undo`면 합치기를 되돌리지도 못했다(준비한 저장소를 버렸다: 다시 시도하지 않고 취소 뒤 처음부터).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    push_failed: bool,
}

/**
 * 준비한 저장소로 연결한다. `merge`면 먼저 지금 노트 폴더의 노트를 저장소 폴더에 합친다(복사 → 이번에 복사한 파일만 담은 커밋).
 * 그다음 확정(키체인 → 연결 정보 → 노트 폴더 바꾸기)하고, 합친 커밋이 있으면 원격 `main`에 올린다.
 * 합치기나 확정이 실패하면 이번 커밋과 복사한 것을 되돌려 저장소 폴더를 합치기 전과 같게 하고 실패한다. 로그인과 준비한 저장소는
 * 그대로라 로그인 없이 다시 시도할 수 있다. 올리기만 실패하면 연결은 그대로이고 `push_failed`다.
 * 쓰던 노트가 없거나 지금 노트 폴더가 그 저장소 폴더면 합치지 않는다. 열린 노트 저장과 설정 쓰기 마침은 화면이 먼저 한다.
 */
#[tauri::command]
pub async fn connect_repo(connect: State<'_, Connect>, vault: State<'_, Vault>, attempt: u64, merge: bool) -> CommandResult<Connected> {
    let (token, prepared) = {
        let mut login = connect.login();
        if login.busy {
            return Err(CommandError::other("이미 연결하는 중이다"));
        }
        let ready = match (&login.token, &login.prepared, login.attempt == attempt) {
            (Some(token), Some(prepared), true) => (token.clone(), prepared.clone()),
            _ => return Err(CommandError::other("준비한 저장소가 없다")),
        };
        login.busy = true;
        ready
    };
    let source = vault.current().map(|root| root.path).filter(|path| merge && !same_folder(path, &prepared.folder));
    let base = connect.dirs.notes.clone();
    let (worker_token, worker) = (token.clone(), prepared.clone());
    // 합친 것: 복사한 것과(복사한 파일이 있으면) 그 커밋.
    let merged = tauri::async_runtime::spawn_blocking(move || -> io::Result<Option<(merge::Copied, Option<repo::Import>)>> {
        let Some(source) = source else { return Ok(None) };
        if merge::count_notes(&source)? == 0 {
            return Ok(None);
        }
        // 저장소가 아는 자리(`main`에 있지만 작업 폴더에서 지운 것, 인덱스에만 있는 것)는 복사가 피한다.
        let tracked = repo::tracked_paths(&worker.folder)?;
        let copied = merge::copy_into(&source, &worker.folder, &tracked)?;
        if copied.files.is_empty() {
            return Ok(Some((copied, None)));
        }
        match repo::commit_import(&worker.folder, &copied.files, &worker.target(&base, &worker_token)) {
            Ok(import) => Ok(Some((copied, Some(import)))),
            // 커밋을 되돌리지 못했으면 복사한 파일을 지우지 않는다(남은 커밋이나 다른 작업이 그 파일을 갖고 있을 수 있다).
            Err(e) if merge::UndoFailed::is(&e) => Err(e),
            Err(e) => match merge::undo(&copied) {
                Ok(()) => Err(e),
                Err(_) => Err(merge::UndoFailed::error()),
            },
        }
    })
    .await;

    // 확정은 로그인 상태를 잡은 채 한다(올리기는 놓은 뒤에).
    let merged = {
        let mut login = connect.login();
        login.busy = false;
        // 되돌리기까지 실패하면 저장소 폴더가 합치기 전과 같다고 볼 수 없다: 준비한 저장소를 버려 그대로 다시 합치지 않는다
        // (`다시 시도`는 실패하고 `취소` 뒤 처음부터 다시 준비한다).
        let merged = match merged {
            Ok(Ok(merged)) => merged,
            Ok(Err(e)) if merge::UndoFailed::is(&e) => {
                login.prepared = None;
                return Err(CommandError::undo_failed());
            }
            _ => return Err(CommandError::other("노트를 합치지 못했다")),
        };
        // 확정하지 못하면 합친 것을 되돌리고 `error`를 돌려준다. 되돌리지 못하면 준비한 저장소를 버리고 되돌리기 실패를 알린다.
        let undo = |login: &mut Login, merged: &Option<(merge::Copied, Option<repo::Import>)>, error: CommandError| {
            let Some((copied, import)) = merged else { return error };
            // 커밋을 먼저 되돌리고, 그것이 됐을 때만 복사한 파일을 지운다(그사이 `main`이 바뀌었으면 파일도 남긴다).
            let reverted = import.as_ref().map_or(Ok(()), |import| repo::undo_import(&prepared.folder, import));
            if reverted.and_then(|()| merge::undo(copied)).is_ok() {
                return error;
            }
            login.prepared = None;
            CommandError::undo_failed()
        };
        // 확정: 차례를 확인하고, 키체인 → 연결 정보 → 노트 폴더 순서. 취소·로그아웃과 엇갈리지 않는다.
        if login.attempt != attempt {
            return Err(undo(&mut login, &merged, CommandError::other("취소된 로그인")));
        }
        if let Err(e) = save_connection(&connect.dirs, &prepared, &token) {
            return Err(undo(&mut login, &merged, e));
        }
        *login = Login { attempt: login.attempt + 1, ..Login::default() };
        vault.set(Some(Root { path: prepared.folder.clone(), create: false, login: Some(prepared.login.clone()) }));
        merged
    };

    let Some((_, Some(import))) = merged else { return Ok(Connected { push_failed: false }) };
    let base = connect.dirs.notes.clone();
    let pushed = tauri::async_runtime::spawn_blocking(move || {
        repo::push_import(&prepared.folder, &import, &prepared.target(&base, &token))
    })
    .await;
    Ok(Connected { push_failed: !matches!(pushed, Ok(Ok(()))) })
}

/// 토큰을 키체인에, 연결 정보를 파일에 남긴다. 연결 정보를 쓰지 못하면 키체인도 되돌린다(성공한 연결만 남긴다).
/// 그 계정의 앞선 토큰이 있었으면 그것으로. 앞선 토큰을 읽지 못하면(없음이 아니라 읽지 못함) 되돌릴 수 없으므로 바꾸지 않고 실패한다.
fn save_connection(dirs: &Dirs, prepared: &Prepared, token: &str) -> CommandResult<()> {
    let account = &prepared.login;
    let previous = keychain::read(account).map_err(|_| CommandError::other("키체인의 기존 토큰을 읽지 못해 바꾸지 않는다"))?;
    keychain::store(account, token).map_err(|_| CommandError::other("키체인에 넣지 못했다"))?;
    if let Err(e) = connection::save(&dirs.config, &Saved::Github { login: account.clone(), folder: prepared.folder.clone() }) {
        let restored = match previous {
            Some(old) => keychain::store(account, &old),
            None => keychain::delete(account),
        };
        return Err(match restored {
            Ok(()) => e.into(),
            Err(_) => CommandError::other("연결 정보를 쓰지 못했고 키체인도 되돌리지 못했다"),
        });
    }
    Ok(())
}

/// `시작하기`: 안내를 끝내고 창을 노트 창 크기로 키운다.
#[tauri::command]
pub fn start_notes(app: AppHandle, vault: State<'_, Vault>) -> CommandResult<()> {
    vault.root()?;
    // 창을 맞추지 못해도 노트 폴더는 이미 정해졌다: 화면은 노트 화면으로 간다(상태와 화면을 어긋나게 하지 않는다).
    let _ = window::apply(&app, window::Mode::Notes);
    Ok(())
}

/// 로그아웃: 연결 정보를 '로그아웃한 폴더'로 먼저 고쳐 쓰고, 그것이 성공한 뒤에 키체인의 토큰을 지운다(지우지 못해도 계속:
/// 남은 토큰은 다음 연결 때 덮어쓴다). 노트 폴더와 노트 화면은 그대로다. GitHub 쪽 승인과 저장소는 건드리지 않는다.
/// 연결 정보를 고쳐 쓰지 못하면 아무것도 바꾸지 않고 실패한다.
#[tauri::command]
pub fn logout(connect: State<'_, Connect>, vault: State<'_, Vault>) -> CommandResult<()> {
    // 로그인 상태를 잡은 채 한다(연결 확정·`다음에`와 엇갈리지 않는다).
    let mut login = connect.login();
    let Some(Root { path, login: Some(account), .. }) = vault.current() else { return Ok(()) };
    connection::save(&connect.dirs.config, &Saved::Folder { folder: path.clone() })?;
    let _ = keychain::delete(&account);
    login.reset();
    vault.set(Some(Root { path, create: false, login: None }));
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

    #[test]
    fn the_note_folder_is_shown_from_the_documents_folder() {
        let dirs = Dirs { config: PathBuf::from("/c"), notes: PathBuf::from("/Users/me/Documents/Mindleaf") };
        assert_eq!(shown_folder(&dirs, &dirs.notes.join("octocat/mindleaf-notes")), "문서/Mindleaf/octocat/mindleaf-notes");
        assert_eq!(shown_folder(&dirs, &dirs.local_folder()), "문서/Mindleaf/_local");
        assert_eq!(shown_folder(&dirs, std::path::Path::new("/elsewhere/notes")), "/elsewhere/notes");
    }
}
