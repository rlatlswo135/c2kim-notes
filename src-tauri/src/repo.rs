//! GitHub 노트 저장소를 이 Mac의 노트 폴더로 준비한다. 설치된 git을 부르지 않고 libgit2(`git2`)를 쓴다.
//! 토큰은 인증 콜백으로만 넘긴다: 원격 주소와 `.git/config`를 포함해 노트 폴더 안 어디에도 쓰지 않는다.

use crate::merge::UndoFailed;
use crate::vault::{WELCOME_TEXT, rename_no_replace};
use git2::{Cred, Direction, FetchOptions, PushOptions, RemoteCallbacks, Repository, Signature, build::RepoBuilder};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// 첫 커밋의 파일 이름과 메시지.
const WELCOME_FILE: &str = "시작하기.md";
const FIRST_COMMIT_MESSAGE: &str = "시작하기";
const MAIN: &str = "refs/heads/main";

/// 준비할 저장소. 노트 폴더는 `base/<login>/<name>`이다.
pub struct Target<'a> {
    /// `~/Documents/Mindleaf`.
    pub base: &'a Path,
    pub login: &'a str,
    pub name: &'a str,
    /// 내려받을 주소(`https://github.com/<login>/<name>.git`). 로그인 정보가 들어 있지 않다.
    pub url: &'a str,
    pub token: &'a str,
    /// 첫 커밋을 만든 사람의 메일(GitHub의 noreply 주소). 이름은 `login`.
    pub email: &'a str,
}

/// GitHub와의 통신이 이만큼 아무 응답이 없으면 실패로 본다. 전체 시간 제한은 없다.
pub const SERVER_TIMEOUT_MS: i32 = 30_000;

/// libgit2의 통신 제한(읽기·쓰기 응답 없음, 연결)을 건다. 앱 전체에 한 번 걸면 된다.
pub fn set_timeouts() {
    // SAFETY: libgit2 전역 설정을 바꾼다. 통신이 없는 시작 때 부르며 값은 양수다.
    unsafe {
        let _ = git2::opts::set_server_timeout_in_milliseconds(SERVER_TIMEOUT_MS);
        let _ = git2::opts::set_server_connect_timeout_in_milliseconds(SERVER_TIMEOUT_MS);
    }
}

/**
 * 노트 폴더를 준비하고 그 경로를 돌려준다.
 * - 폴더가 없거나 비어 있으면 계정 폴더 안의 숨김 임시 폴더에 다 내려받은 뒤 제자리로 옮긴다. 도중에 실패하면 임시 폴더를 지운다.
 *   앞서 앱이 도중에 끝나 남은 임시 폴더도 지운다.
 * - 폴더가 이미 있고 `.git`의 origin이 같은 저장소면 다시 받지 않고 그대로 쓴다. 그 밖의 것이 들어 있으면 오류이고 아무것도 지우지 않는다.
 * - 원격에 커밋이 없으면 `시작하기.md` 첫 커밋(이미 만든 것이 있으면 그것)을 `main`에 푸시한다. 원격에 커밋이 있으면 아무것도 올리지 않는다.
 *   첫 커밋은 비어 있는 폴더에만 만들고, 올리는 것은 앱이 만든 첫 커밋 하나뿐이다: 그 밖의 이력·스테이징·파일이 있으면
 *   아무것도 바꾸거나 올리지 않고 실패한다.
 * - 통신(비었는지 보기·푸시)은 폴더의 원격 설정이 아니라 확인한 주소(`target.url`)로만 하고, 토큰도 그 주소에만 준다.
 */
pub fn prepare(target: &Target) -> io::Result<PathBuf> {
    let account = target.base.join(target.login);
    fs::create_dir_all(&account)?;
    remove_stale_temps(&account, target.name)?;
    let folder = account.join(target.name);
    let repo = if is_missing_or_empty(&folder)? {
        clone_into_place(target, &account, &folder)?
    } else {
        open_same_repo(&folder, target.url)?
    };
    if remote_is_empty(&repo, target)? {
        let first = match local_history(&repo)? {
            History::Nothing => commit_welcome(&repo, target)?,
            History::OnlyWelcome(first) => first,
            History::Other => {
                return Err(io::Error::other("올리지 않은 다른 이력이나 파일이 있어 첫 커밋을 올리지 않는다"));
            }
        };
        // 새로 만든 커밋도 다시 올리는 커밋과 같은 검사를 거친 뒤에만 올린다.
        let commit = repo.find_commit(first).map_err(git_error)?;
        if !is_welcome_commit(&repo, &commit)? {
            return Err(io::Error::other("첫 커밋이 예상한 내용이 아니다"));
        }
        push_first(&repo, target, first)?;
    }
    Ok(folder)
}

fn temp_prefix(name: &str) -> String {
    format!(".{name}-cloning-")
}

/// 앞서 도중에 끝난 내려받기의 임시 폴더를 지운다.
fn remove_stale_temps(account: &Path, name: &str) -> io::Result<()> {
    let prefix = temp_prefix(name);
    for entry in fs::read_dir(account)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with(&prefix) && entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

/// 없으면 true. 비어 있는 폴더는 지우고 없는 것으로 본다.
fn is_missing_or_empty(folder: &Path) -> io::Result<bool> {
    match fs::read_dir(folder) {
        Ok(mut entries) => {
            if entries.next().is_some() {
                return Ok(false);
            }
            fs::remove_dir(folder)?;
            Ok(true)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e),
    }
}

fn clone_into_place(target: &Target, account: &Path, folder: &Path) -> io::Result<Repository> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = account.join(format!("{}{}-{n}", temp_prefix(target.name), std::process::id()));
    let mut fetch = FetchOptions::new();
    fetch.remote_callbacks(callbacks(target));
    let cloned = RepoBuilder::new().fetch_options(fetch).clone(target.url, &temp);
    // 설정의 주소 바꾸기 때문에 다른 곳에서 받았으면 제자리에 두지 않는다.
    let placed = cloned.map_err(git_error).and_then(|repo| {
        checked_remote(&repo, target)?;
        drop(repo);
        rename_no_replace(&temp, folder)
    });
    if let Err(e) = placed {
        let _ = fs::remove_dir_all(&temp);
        return Err(e);
    }
    Repository::open(folder).map_err(git_error)
}

/// 이미 있는 폴더가 같은 저장소(origin이 `url`)면 연다. 아니면 오류이고 아무것도 건드리지 않는다.
fn open_same_repo(folder: &Path, url: &str) -> io::Result<Repository> {
    let not_ours = || io::Error::new(io::ErrorKind::AlreadyExists, "노트 폴더 자리에 다른 것이 있다");
    if !folder.join(".git").exists() {
        return Err(not_ours());
    }
    let repo = Repository::open(folder).map_err(|_| not_ours())?;
    let same = repo
        .find_remote("origin")
        .ok()
        .and_then(|remote| remote.url().ok().map(|u| same_remote(u, url)))
        .unwrap_or(false);
    if !same {
        return Err(not_ours());
    }
    Ok(repo)
}

/// 원격 주소가 같은지: 대소문자를 가리지 않고, 주소에 든 로그인 정보와 끝의 `.git`·`/`는 빼고 비교한다.
pub fn same_remote(a: &str, b: &str) -> bool {
    fn key(url: &str) -> String {
        let url = url.trim();
        let (scheme, rest) = url.split_once("://").map_or(("", url), |(s, r)| (s, r));
        let rest = rest.rsplit_once('@').filter(|(user, _)| !user.contains('/')).map_or(rest, |(_, host)| host);
        let rest = rest.trim_end_matches('/').to_lowercase();
        let rest = rest.strip_suffix(".git").unwrap_or(&rest);
        format!("{}://{rest}", scheme.to_lowercase())
    }
    key(a) == key(b)
}

/// 인증을 묻는 주소(`asked`)가 확인한 저장소(`expected`)일 때만 토큰을 준다.
fn token_for<'a>(asked: &str, expected: &str, token: &'a str) -> Option<&'a str> {
    same_remote(asked, expected).then_some(token)
}

/// 토큰으로 https에 인증한다(확인한 저장소에만). 사용자 이름은 GitHub가 보지 않으므로 정해진 값을 쓴다.
fn callbacks<'a>(target: &'a Target) -> RemoteCallbacks<'a> {
    let mut callbacks = RemoteCallbacks::new();
    let mut tried = false;
    callbacks.credentials(move |url, _, _| {
        // 같은 토큰을 거듭 내면 libgit2가 끝없이 다시 묻는다. 한 번 거절되면 실패로 끝낸다.
        if std::mem::replace(&mut tried, true) {
            return Err(git2::Error::from_str("GitHub가 토큰을 받지 않았다"));
        }
        match token_for(url, target.url, target.token) {
            Some(token) => Cred::userpass_plaintext("x-access-token", token),
            None => Err(git2::Error::from_str("확인하지 않은 주소에는 토큰을 주지 않는다")),
        }
    });
    callbacks
}

/// 로컬 이력의 상태: 아무것도 없다(첫 커밋을 만들어도 된다) / 앱이 만든 첫 커밋(그 커밋)만 있다 / 그 밖.
enum History {
    Nothing,
    OnlyWelcome(git2::Oid),
    Other,
}

/// 읽다가 실패하면 오류다(모르는 상태를 '없다'로 보지 않는다).
fn local_history(repo: &Repository) -> io::Result<History> {
    let mut branches = Vec::new();
    for reference in repo.references_glob("refs/heads/*").map_err(git_error)? {
        branches.push(reference.map_err(git_error)?.name().map_err(git_error)?.to_string());
    }
    if branches.is_empty() {
        let workdir = repo.workdir().ok_or_else(|| io::Error::other("작업 폴더가 없는 저장소"))?;
        let mut files = 0;
        for entry in fs::read_dir(workdir)? {
            if entry?.file_name() != ".git" {
                files += 1;
            }
        }
        let staged = repo.index().map_err(git_error)?.len();
        return Ok(if files == 0 && staged == 0 { History::Nothing } else { History::Other });
    }
    if branches != [MAIN] {
        return Ok(History::Other);
    }
    let commit = repo.find_reference(MAIN).and_then(|r| r.peel_to_commit()).map_err(git_error)?;
    Ok(if is_welcome_commit(repo, &commit)? { History::OnlyWelcome(commit.id()) } else { History::Other })
}

/// 앱이 만든 첫 커밋인지: 부모 없음, 메시지 `시작하기`, 트리에 보통 파일 `시작하기.md` 하나, 그 내용이 `WELCOME_TEXT` 그대로.
fn is_welcome_commit(repo: &Repository, commit: &git2::Commit) -> io::Result<bool> {
    if commit.parent_count() != 0 || commit.message().ok() != Some(FIRST_COMMIT_MESSAGE) {
        return Ok(false);
    }
    let tree = commit.tree().map_err(git_error)?;
    let Some(entry) = tree.get_name(WELCOME_FILE).filter(|_| tree.len() == 1) else { return Ok(false) };
    if entry.kind() != Some(git2::ObjectType::Blob) || entry.filemode() != 0o100644 {
        return Ok(false);
    }
    let blob = repo.find_blob(entry.id()).map_err(git_error)?;
    Ok(blob.content() == WELCOME_TEXT.as_bytes())
}

/// 확인한 주소의 원격. 폴더의 원격 설정·별도 푸시 주소를 쓰지 않고, 설정의 주소 바꾸기로 실제 주소가
/// 확인한 주소와 달라졌으면(가져오기든 올리기든) 아무것도 보내지 않고 실패한다.
fn checked_remote<'r>(repo: &'r Repository, target: &Target) -> io::Result<git2::Remote<'r>> {
    let remote = repo.remote_anonymous(target.url).map_err(git_error)?;
    let fetch_ok = remote.url().is_ok_and(|url| same_remote(url, target.url));
    let push_ok = remote.pushurl().map_err(git_error)?.is_none_or(|url| same_remote(url, target.url));
    if !(fetch_ok && push_ok) {
        return Err(io::Error::other("설정이 저장소 주소를 다른 곳으로 바꾼다"));
    }
    Ok(remote)
}

fn remote_is_empty(repo: &Repository, target: &Target) -> io::Result<bool> {
    let mut remote = checked_remote(repo, target)?;
    let connection = remote.connect_auth(Direction::Fetch, Some(callbacks(target)), None).map_err(git_error)?;
    let empty = connection.list().map_err(git_error)?.iter().all(|head| head.name() == "HEAD");
    Ok(empty)
}

/// `시작하기.md` 하나로 `main`의 첫 커밋을 만들고 그 커밋을 돌려준다(만든 사람은 그 계정).
/// 트리는 저장소의 인덱스가 아니라 정해 둔 내용 하나로 직접 만든다: 그사이 인덱스에 무엇이 들어와도 커밋에 섞이지 않는다.
/// 그다음 작업 폴더와 인덱스를 그 커밋에 맞춘다.
fn commit_welcome(repo: &Repository, target: &Target) -> io::Result<git2::Oid> {
    let blob = repo.blob(WELCOME_TEXT.as_bytes()).map_err(git_error)?;
    let mut builder = repo.treebuilder(None).map_err(git_error)?;
    builder.insert(WELCOME_FILE, blob, 0o100644).map_err(git_error)?;
    let tree = repo.find_tree(builder.write().map_err(git_error)?).map_err(git_error)?;
    let who = Signature::now(target.login, target.email).map_err(git_error)?;
    let first = repo.commit(Some(MAIN), &who, &who, FIRST_COMMIT_MESSAGE, &tree, &[]).map_err(git_error)?;
    repo.set_head(MAIN).map_err(git_error)?;
    let workdir = repo.workdir().ok_or_else(|| io::Error::other("작업 폴더가 없는 저장소"))?;
    fs::write(workdir.join(WELCOME_FILE), WELCOME_TEXT)?;
    let mut index = repo.index().map_err(git_error)?;
    index.read_tree(&tree).map_err(git_error)?;
    index.write().map_err(git_error)?;
    Ok(first)
}

/// 확인한 첫 커밋(`first`)을 원격 `main`에 올린다(다음 준비는 원격에 커밋이 있어 아무것도 올리지 않는다).
fn push_first(repo: &Repository, target: &Target, first: git2::Oid) -> io::Result<()> {
    push_pinned(repo, target, first, git2::Oid::ZERO_SHA1, "first-commit")
}

/// 커밋 하나(`commit`)를 원격 `main`에 올린다. 확인한 뒤 `main`이 다른 커밋을 가리키게 돼도 그 커밋만 간다:
/// 이번만 쓰는 새 참조에 그 커밋을 박아 올리고 지운다. 이미 있는 참조는 덮거나 지우지 않는다. 강제로 덮어쓰지 않는다.
/// 올리는 그 연결에서 원격 `main`이 `expected`(없으면 0)일 때만 바꾼다(`push_ref`).
fn push_pinned(repo: &Repository, target: &Target, commit: git2::Oid, expected: git2::Oid, label: &str) -> io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let pinned_name = loop {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let name = format!("refs/mindleaf/{label}-{}-{n}", std::process::id());
        if repo.find_reference(&name).is_err() {
            break name;
        }
    };
    let mut pinned = repo.reference(&pinned_name, commit, false, "커밋 올리기").map_err(git_error)?;
    let pushed = push_ref(repo, target, &pinned_name, expected);
    // 임시 참조를 지우지 못해도 올린 결과는 그대로다(로컬에 이름 하나가 남을 뿐, 다음 올리기는 새 이름을 쓴다).
    let _ = pinned.delete();
    pushed
}

/// 합친 노트의 커밋 메시지.
const IMPORT_MESSAGE: &str = "이 Mac의 노트 가져오기";

/// 합친 노트를 담은 커밋. 되돌리기·올리기에 쓴다.
#[derive(Debug)]
pub struct Import {
    pub commit: git2::Oid,
    parent: git2::Oid,
    /// 커밋에 담은 파일. 커밋 전에는 인덱스에 없던 자리다.
    files: Vec<String>,
}

/**
 * 노트 폴더(`folder`, `main`이 지금 가지인 저장소)에 이번에 복사한 파일(`files`, 폴더 기준 `/` 경로)만 담은 커밋을 `main`에 만든다.
 * 메시지는 `이 Mac의 노트 가져오기`, 만든 사람은 그 계정. 트리는 저장소의 인덱스가 아니라 `main`의 트리에 그 파일들을 더해 직접 만든다:
 * 전부터 있던 올리지 않은 변경(스테이징 포함)은 커밋에 섞이지 않고 그대로 남는다. 그다음 인덱스의 그 파일 자리만 커밋에 맞춘다.
 */
pub fn commit_import(folder: &Path, files: &[String], target: &Target) -> io::Result<Import> {
    let repo = Repository::open(folder).map_err(git_error)?;
    let head = repo.head().map_err(git_error)?;
    if head.name().ok() != Some(MAIN) {
        return Err(io::Error::other("main이 아닌 가지에는 합친 노트를 커밋하지 않는다"));
    }
    let parent = head.peel_to_commit().map_err(git_error)?;
    let parent_tree = parent.tree().map_err(git_error)?;
    // 되돌리는 데 필요한 것(인덱스와 그 자리의 원래 항목)은 `main`을 바꾸기 전에 모두 확보한다.
    let mut index = repo.index().map_err(git_error)?;
    for file in files {
        // 복사는 저장소가 아는 자리를 피한다(`tracked_paths`). 그래도 겹치면(같은 경로, 그 위 폴더 자리의 파일, 그 아래의 파일)
        // 커밋이 그 자리를 바꾸지 않게 멈춘다.
        if known_place(&parent_tree, &index, file)? {
            return Err(io::Error::new(io::ErrorKind::AlreadyExists, "저장소가 이미 아는 자리에는 커밋하지 않는다"));
        }
    }
    let mut staged = git2::Index::new().map_err(git_error)?;
    staged.read_tree(&parent_tree).map_err(git_error)?;
    for file in files {
        let bytes = fs::read(folder.join(file))?;
        let blob = repo.blob(&bytes).map_err(git_error)?;
        staged.add(&index_entry(file, blob, bytes.len())).map_err(git_error)?;
    }
    let tree = repo.find_tree(staged.write_tree_to(&repo).map_err(git_error)?).map_err(git_error)?;
    let who = Signature::now(target.login, target.email).map_err(git_error)?;
    // `main`이 그사이 다른 커밋으로 옮겨졌으면 libgit2가 거절한다(부모가 가지 끝이어야 한다).
    let commit = repo.commit(Some(MAIN), &who, &who, IMPORT_MESSAGE, &tree, &[&parent]).map_err(git_error)?;
    let import = Import { commit, parent: parent.id(), files: files.to_vec() };
    // 여기부터 실패하면 이번 커밋과 인덱스를 되돌린다. 되돌리지 못하면 `UndoFailed`.
    let updated = files.iter().try_for_each(|f| index.add_path(Path::new(f))).and_then(|()| index.write());
    if let Err(e) = updated {
        return Err(match undo_import(folder, &import) {
            Ok(()) => git_error(e),
            Err(_) => UndoFailed::error(),
        });
    }
    Ok(import)
}

/// `path`(또는 그 위 폴더 자리, 그 아래)가 `main` 트리나 인덱스에 이미 있는지.
fn known_place(tree: &git2::Tree, index: &git2::Index, path: &str) -> io::Result<bool> {
    let parts: Vec<&str> = path.split('/').collect();
    for end in 1..=parts.len() {
        let prefix = parts[..end].join("/");
        match tree.get_path(Path::new(&prefix)) {
            // 위 폴더 자리에 폴더가 있는 것은 괜찮다. 파일이 있거나, 이 경로 자체가 있으면 겹친다.
            Ok(entry) if end == parts.len() || entry.kind() != Some(git2::ObjectType::Tree) => return Ok(true),
            Ok(_) => {}
            Err(e) if e.code() == git2::ErrorCode::NotFound => {}
            Err(e) => return Err(git_error(e)),
        }
        if index.get_path(Path::new(&prefix), 0).is_some() {
            return Ok(true);
        }
    }
    let below = format!("{path}/");
    Ok(index.iter().any(|entry| entry.path.starts_with(below.as_bytes())))
}

/// 노트 폴더의 저장소가 아는 파일(`main`의 트리와 인덱스, 폴더 기준 `/` 경로). 합치기가 이 자리를 피한다.
/// `main`을 읽지 못하면 오류다(빈 목록으로 보지 않는다).
pub fn tracked_paths(folder: &Path) -> io::Result<Vec<String>> {
    let repo = Repository::open(folder).map_err(git_error)?;
    let mut paths = Vec::new();
    let tree = repo.find_reference(MAIN).and_then(|r| r.peel_to_tree()).map_err(git_error)?;
    let mut failed = false;
    tree.walk(git2::TreeWalkMode::PreOrder, |dir, entry| {
        if entry.kind() != Some(git2::ObjectType::Tree) {
            match entry.name() {
                Ok(name) => paths.push(format!("{dir}{name}")),
                Err(_) => failed = true,
            }
        }
        git2::TreeWalkResult::Ok
    })
    .map_err(git_error)?;
    if failed {
        return Err(io::Error::other("저장소의 파일 이름이 글자가 아니다"));
    }
    for entry in repo.index().map_err(git_error)?.iter() {
        paths.push(String::from_utf8_lossy(&entry.path).into_owned());
    }
    Ok(paths)
}

fn index_entry(path: &str, id: git2::Oid, len: usize) -> git2::IndexEntry {
    let zero = git2::IndexTime::new(0, 0);
    git2::IndexEntry {
        ctime: zero,
        mtime: zero,
        dev: 0,
        ino: 0,
        mode: 0o100644,
        uid: 0,
        gid: 0,
        file_size: len as u32,
        id,
        flags: path.len().min(0xfff) as u16,
        flags_extended: 0,
        path: path.as_bytes().to_vec(),
    }
}

/// 합친 노트의 커밋을 되돌린다: `main`을 부모로, 인덱스에서는 그 파일들을 뺀다(커밋 전에 없던 자리). 파일은 `merge::undo`가 지운다.
/// 그사이 `main`이 다른 커밋으로 옮겨졌으면(다른 작업) 되감거나 인덱스를 고치지 않고 오류다. 하나라도 되돌리지 못하면 오류다.
pub fn undo_import(folder: &Path, import: &Import) -> io::Result<()> {
    let repo = Repository::open(folder).map_err(git_error)?;
    if repo.refname_to_id(MAIN).map_err(git_error)? != import.commit {
        return Err(io::Error::other("main이 그사이 바뀌어 되돌리지 않는다"));
    }
    repo.reference_matching(MAIN, import.parent, true, import.commit, "합친 노트 되돌리기").map_err(git_error)?;
    let mut index = repo.index().map_err(git_error)?;
    for path in &import.files {
        match index.remove_path(Path::new(path)) {
            Err(e) if e.code() != git2::ErrorCode::NotFound => return Err(git_error(e)),
            _ => {}
        }
    }
    index.write().map_err(git_error)
}

/// 합친 노트의 커밋을 원격 `main`에 올린다. 원격 `main`이 그 커밋의 부모일 때만(방금 만든 커밋 하나만 가게) 올리고,
/// 원격이 앞서 있거나 뒤에 있거나 없으면 아무것도 보내지 않고 실패한다. 통신과 토큰은 확인한 주소로만 간다.
pub fn push_import(folder: &Path, import: &Import, target: &Target) -> io::Result<()> {
    let repo = Repository::open(folder).map_err(git_error)?;
    push_pinned(&repo, target, import.commit, import.parent, "import")
}

/// `local`을 원격 `main`에 올린다(강제 없음). 올리는 연결이 알려 준 원격 `main`의 지금 값이 `expected`가 아니면
/// 아무것도 보내지 않고 실패한다: 확인과 올리기 사이에 원격이 바뀌거나 지워지거나 되감겨도 다른 커밋까지 가지 않는다.
fn push_ref(repo: &Repository, target: &Target, local: &str, expected: git2::Oid) -> io::Result<()> {
    let mut remote = checked_remote(repo, target)?;
    let mut rejected: Option<String> = None;
    let mut callbacks = callbacks(target);
    callbacks.push_negotiation(move |updates| {
        let ok = updates.iter().all(|u| u.dst_refname().ok() == Some(MAIN) && u.src() == expected);
        if ok { Ok(()) } else { Err(git2::Error::from_str("원격 main이 예상한 커밋이 아니라 올리지 않는다")) }
    });
    callbacks.push_update_reference(|_, status| {
        if let Some(message) = status {
            rejected = Some(message.to_string());
        }
        Ok(())
    });
    let mut options = PushOptions::new();
    options.remote_callbacks(callbacks);
    remote.push(&[format!("{local}:{MAIN}")], Some(&mut options)).map_err(git_error)?;
    drop(options);
    match rejected {
        Some(message) => Err(io::Error::other(format!("푸시를 거절했다: {message}"))),
        None => Ok(()),
    }
}

fn git_error(e: git2::Error) -> io::Error {
    io::Error::other(e.message().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;
    use std::fs;

    fn target<'a>(base: &'a Path, remote: &'a str) -> Target<'a> {
        Target {
            base,
            login: "octocat",
            name: "mindleaf-notes",
            url: remote,
            token: "gho_secret_token_value",
            email: "1+octocat@users.noreply.github.com",
        }
    }

    #[test]
    fn empty_remote_gets_the_welcome_note_as_the_first_commit_on_main() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");

        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert_eq!(folder, base.join("octocat/mindleaf-notes"));
        assert!(fs::read_to_string(folder.join("시작하기.md")).unwrap().starts_with("# 시작하기"));

        let remote = git2::Repository::open_bare(&remote).unwrap();
        let main = remote.find_reference("refs/heads/main").unwrap().peel_to_commit().unwrap();
        assert_eq!(main.message().ok(), Some("시작하기"));
        assert_eq!(main.parent_count(), 0);
        assert_eq!(main.author().name().ok(), Some("octocat"));
        assert_eq!(main.author().email().ok(), Some("1+octocat@users.noreply.github.com"));
        assert!(main.tree().unwrap().get_name("시작하기.md").is_some());
    }

    /// 커밋 하나(`files`)가 든 원격 저장소를 만든다.
    fn remote_with_commit(path: &Path, files: &[(&str, &str)]) {
        let work = path.with_extension("work");
        let repo = git2::Repository::init(&work).unwrap();
        let mut index = repo.index().unwrap();
        for (name, body) in files {
            fs::write(work.join(name), body).unwrap();
            index.add_path(Path::new(name)).unwrap();
        }
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("other", "other@example.com").unwrap();
        repo.set_head("refs/heads/main").unwrap();
        repo.commit(Some("HEAD"), &who, &who, "다른 Mac", &tree, &[]).unwrap();
        // GitHub처럼 원격의 HEAD가 기본 가지(main)를 가리킨다.
        git2::Repository::init_bare(path).unwrap().set_head("refs/heads/main").unwrap();
        let mut origin = repo.remote("origin", path.to_str().unwrap()).unwrap();
        origin.push(&["refs/heads/main:refs/heads/main"], None).unwrap();
    }

    fn commit_count(remote: &Path) -> usize {
        let repo = git2::Repository::open_bare(remote).unwrap();
        let mut walk = repo.revwalk().unwrap();
        walk.push_ref("refs/heads/main").unwrap();
        walk.count()
    }

    #[test]
    fn remote_with_commits_is_downloaded_and_nothing_is_pushed() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "다른 Mac에서 쓴 노트")]);
        let base = t.path().join("Mindleaf");

        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert_eq!(fs::read_to_string(folder.join("메모.md")).unwrap(), "다른 Mac에서 쓴 노트");
        assert!(!folder.join("시작하기.md").exists());
        assert_eq!(commit_count(&remote), 1);
    }

    #[test]
    fn the_token_is_written_nowhere_in_the_note_folder() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();

        let config = fs::read_to_string(folder.join(".git/config")).unwrap();
        assert!(config.contains(remote.to_str().unwrap()));
        let mut stack = vec![folder.clone()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                } else {
                    let bytes = fs::read(&path).unwrap();
                    let found = bytes.windows(b"gho_secret_token_value".len()).any(|w| w == b"gho_secret_token_value");
                    assert!(!found, "토큰이 {}에 있다", path.display());
                }
            }
        }
    }

    #[test]
    fn the_same_repository_folder_is_reused_with_its_unpushed_files() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        fs::write(folder.join("올리지 않은 노트.md"), "이 Mac에만").unwrap();
        fs::write(folder.join("메모.md"), "고친 내용").unwrap();

        // 원격 주소의 대소문자·끝의 `.git`·로그인 정보가 달라도 같은 저장소다.
        assert!(same_remote("https://GitHub.com/OctoCat/mindleaf-notes", "https://x-access-token:abc@github.com/octocat/mindleaf-notes.git/"));
        assert!(!same_remote("https://github.com/octocat/mindleaf-notes.git", "https://github.com/octocat/other.git"));

        assert_eq!(prepare(&target(&base, remote.to_str().unwrap())).unwrap(), folder);
        assert_eq!(fs::read_to_string(folder.join("올리지 않은 노트.md")).unwrap(), "이 Mac에만");
        assert_eq!(fs::read_to_string(folder.join("메모.md")).unwrap(), "고친 내용");
        assert_eq!(commit_count(&remote), 1);
    }

    #[test]
    fn an_empty_folder_counts_as_missing_and_anything_else_is_left_alone() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        t.dir("Mindleaf/octocat/mindleaf-notes");
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert!(folder.join("시작하기.md").is_file());

        // 다른 원격의 저장소나 저장소가 아닌 폴더는 건드리지 않는다.
        let other = t.path().join("other.git");
        git2::Repository::init_bare(&other).unwrap();
        assert!(prepare(&target(&base, other.to_str().unwrap())).is_err());
        assert!(folder.join("시작하기.md").is_file());

        let base2 = t.path().join("Notes 2");
        t.file("Notes 2/octocat/mindleaf-notes/내 파일.md", b"keep");
        assert!(prepare(&target(&base2, remote.to_str().unwrap())).is_err());
        assert_eq!(fs::read(base2.join("octocat/mindleaf-notes/내 파일.md")).unwrap(), b"keep");
    }

    #[test]
    fn a_failed_download_leaves_no_folder_and_a_retry_starts_over() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        let base = t.path().join("Mindleaf");
        // 앞서 도중에 끝난 내려받기의 임시 폴더.
        t.file("Mindleaf/octocat/.mindleaf-notes-cloning-1-0/반쯤.md", b"half");

        assert!(prepare(&target(&base, remote.to_str().unwrap())).is_err());
        let left: Vec<_> = fs::read_dir(base.join("octocat")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert!(left.is_empty(), "남은 것: {left:?}");

        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert!(folder.join("메모.md").is_file());
    }

    #[test]
    #[cfg(unix)]
    fn a_failed_first_push_is_retried_by_the_next_prepare() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        let lock = |mode| {
            for dir in ["objects", "refs", "refs/heads"] {
                fs::set_permissions(remote.join(dir), fs::Permissions::from_mode(mode)).unwrap();
            }
        };

        lock(0o555);
        let failed = prepare(&target(&base, remote.to_str().unwrap()));
        lock(0o755);
        assert!(failed.is_err());
        assert!(git2::Repository::open_bare(&remote).unwrap().find_reference("refs/heads/main").is_err());

        // 이미 만든 첫 커밋을 다시 올린다(새로 만들지 않는다).
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert!(folder.join("시작하기.md").is_file());
        assert_eq!(commit_count(&remote), 1);
    }

    #[test]
    fn the_token_is_only_given_to_the_checked_repository() {
        let expected = "https://github.com/octocat/mindleaf-notes.git";
        assert_eq!(token_for("https://github.com/octocat/mindleaf-notes.git", expected, "t"), Some("t"));
        assert_eq!(token_for("https://github.com/OctoCat/mindleaf-notes", expected, "t"), Some("t"));
        assert_eq!(token_for("https://evil.example/octocat/mindleaf-notes.git", expected, "t"), None);
        assert_eq!(token_for("https://github.com/octocat/other.git", expected, "t"), None);
    }

    #[test]
    fn a_separate_push_url_in_the_reused_folder_is_not_used() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let elsewhere = t.path().join("elsewhere.git");
        git2::Repository::init_bare(&elsewhere).unwrap();
        let base = t.path().join("Mindleaf");
        // 첫 푸시가 실패한 폴더(앱의 첫 커밋만 있다)에 다른 푸시 주소가 들어 있다.
        let folder = base.join("octocat/mindleaf-notes");
        let repo = git2::Repository::init(&folder).unwrap();
        repo.remote("origin", remote.to_str().unwrap()).unwrap();
        repo.remote_set_pushurl("origin", Some(elsewhere.to_str().unwrap())).unwrap();
        commit_welcome(&repo, &target(&base, remote.to_str().unwrap())).unwrap();

        prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        assert_eq!(commit_count(&remote), 1);
        assert!(git2::Repository::open_bare(&elsewhere).unwrap().find_reference("refs/heads/main").is_err());
    }

    #[test]
    fn an_empty_remote_never_receives_other_history_or_staged_files() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        let folder = prepare(&target(&base, remote.to_str().unwrap())).unwrap();

        // 원격이 다시 비었는데 폴더에는 그 뒤의 커밋이 있다: 올리지 않고 실패한다.
        let repo = git2::Repository::open(&folder).unwrap();
        fs::write(folder.join("내 노트.md"), "로컬").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("내 노트.md")).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("octocat", "o@example.com").unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        repo.commit(Some("HEAD"), &who, &who, "내 노트", &tree, &[&head]).unwrap();
        fs::remove_dir_all(&remote).unwrap();
        git2::Repository::init_bare(&remote).unwrap();
        assert!(prepare(&target(&base, remote.to_str().unwrap())).is_err());
        assert!(git2::Repository::open_bare(&remote).unwrap().find_reference("refs/heads/main").is_err());
        assert_eq!(fs::read_to_string(folder.join("내 노트.md")).unwrap(), "로컬");

        // 커밋이 없는 폴더라도 스테이징된 것이나 다른 파일이 있으면 첫 커밋을 만들지 않는다.
        let base2 = t.path().join("Notes 2");
        let folder2 = base2.join("octocat/mindleaf-notes");
        let repo2 = git2::Repository::init(&folder2).unwrap();
        repo2.remote("origin", remote.to_str().unwrap()).unwrap();
        fs::write(folder2.join("시작하기.md"), "내가 쓴 시작하기").unwrap();
        let mut index2 = repo2.index().unwrap();
        index2.add_path(Path::new("시작하기.md")).unwrap();
        index2.write().unwrap();
        assert!(prepare(&target(&base2, remote.to_str().unwrap())).is_err());
        assert_eq!(fs::read_to_string(folder2.join("시작하기.md")).unwrap(), "내가 쓴 시작하기");
        assert!(git2::Repository::open_bare(&remote).unwrap().find_reference("refs/heads/main").is_err());
    }

    #[test]
    fn a_rewritten_address_is_refused_before_anything_is_sent() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let elsewhere = t.path().join("elsewhere.git");
        git2::Repository::init_bare(&elsewhere).unwrap();
        let base = t.path().join("Mindleaf");
        let folder = base.join("octocat/mindleaf-notes");
        let repo = git2::Repository::init(&folder).unwrap();
        repo.remote("origin", remote.to_str().unwrap()).unwrap();
        commit_welcome(&repo, &target(&base, remote.to_str().unwrap())).unwrap();
        // 폴더 설정의 주소 바꾸기가 확인한 주소를 다른 곳으로 돌린다.
        repo.config().unwrap().set_str(&format!("url.{}.insteadOf", elsewhere.to_str().unwrap()), remote.to_str().unwrap()).unwrap();

        assert!(prepare(&target(&base, remote.to_str().unwrap())).is_err());
        assert!(git2::Repository::open_bare(&elsewhere).unwrap().find_reference("refs/heads/main").is_err());
        assert!(git2::Repository::open_bare(&remote).unwrap().find_reference("refs/heads/main").is_err());
        // 대소문자만 다른 `.GIT`도 같은 주소다.
        assert!(same_remote("https://github.com/octocat/mindleaf-notes.GIT", "https://github.com/octocat/mindleaf-notes"));
    }

    #[test]
    fn a_first_commit_with_other_content_is_not_pushed() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        let folder = base.join("octocat/mindleaf-notes");
        let repo = git2::Repository::init(&folder).unwrap();
        repo.remote("origin", remote.to_str().unwrap()).unwrap();
        // 이름·메시지·부모는 앱의 첫 커밋과 같지만 내용이 다르다.
        fs::write(folder.join("시작하기.md"), "비밀 메모").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("시작하기.md")).unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("octocat", "o@example.com").unwrap();
        repo.set_head("refs/heads/main").unwrap();
        repo.commit(Some("HEAD"), &who, &who, "시작하기", &tree, &[]).unwrap();

        assert!(prepare(&target(&base, remote.to_str().unwrap())).is_err());
        assert!(git2::Repository::open_bare(&remote).unwrap().find_reference("refs/heads/main").is_err());
        assert_eq!(fs::read_to_string(folder.join("시작하기.md")).unwrap(), "비밀 메모");
    }

    fn main_of(remote: &Path) -> git2::Oid {
        git2::Repository::open_bare(remote).unwrap().refname_to_id("refs/heads/main").unwrap()
    }

    #[test]
    fn the_import_commit_holds_only_the_copied_files_and_is_pushed_as_the_next_commit() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        // 전부터 있던 올리지 않은 변경: 스테이징한 파일과 그냥 둔 파일.
        let repo = git2::Repository::open(&folder).unwrap();
        fs::write(folder.join("스테이징.md"), "s").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("스테이징.md")).unwrap();
        index.write().unwrap();
        fs::write(folder.join("올리지 않은.md"), "u").unwrap();
        // 이번에 복사한 파일.
        t.file("Mindleaf/octocat/mindleaf-notes/개발/가져온.md", "가져옴".as_bytes());
        let before = main_of(&remote);

        let import = commit_import(&folder, &["개발/가져온.md".to_string()], &to).unwrap();
        let commit = repo.find_commit(import.commit).unwrap();
        assert_eq!(commit.message().ok(), Some("이 Mac의 노트 가져오기"));
        assert_eq!(commit.author().name().ok(), Some("octocat"));
        assert_eq!(commit.parent_id(0).unwrap(), before);
        let tree = commit.tree().unwrap();
        assert!(tree.get_path(Path::new("메모.md")).is_ok());
        assert!(tree.get_path(Path::new("개발/가져온.md")).is_ok());
        assert!(tree.get_path(Path::new("스테이징.md")).is_err());
        assert!(tree.get_path(Path::new("올리지 않은.md")).is_err());
        // 전부터 스테이징한 것은 그대로 스테이징돼 있고, 가져온 파일은 깨끗하다.
        let status = |p: &str| repo.status_file(Path::new(p)).unwrap();
        assert_eq!(status("스테이징.md"), git2::Status::INDEX_NEW);
        assert_eq!(status("개발/가져온.md"), git2::Status::CURRENT);

        push_import(&folder, &import, &to).unwrap();
        assert_eq!(main_of(&remote), import.commit);
        assert_eq!(commit_count(&remote), 2);
    }

    #[test]
    fn the_import_is_not_pushed_when_the_remote_moved_or_more_commits_would_go() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        // 다른 Mac이 그사이 올렸다.
        let other = t.path().join("other");
        let other_repo = git2::Repository::clone(remote.to_str().unwrap(), &other).unwrap();
        fs::write(other.join("다른.md"), "d").unwrap();
        let mut index = other_repo.index().unwrap();
        index.add_path(Path::new("다른.md")).unwrap();
        let tree = other_repo.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("other", "o@example.com").unwrap();
        let head = other_repo.head().unwrap().peel_to_commit().unwrap();
        other_repo.commit(Some("HEAD"), &who, &who, "다른 Mac", &tree, &[&head]).unwrap();
        other_repo.find_remote("origin").unwrap().push(&["refs/heads/main:refs/heads/main"], None).unwrap();
        let ahead = main_of(&remote);

        t.file("Mindleaf/octocat/mindleaf-notes/가져온.md", b"g");
        let import = commit_import(&folder, &["가져온.md".to_string()], &to).unwrap();
        assert!(push_import(&folder, &import, &to).is_err());
        assert_eq!(main_of(&remote), ahead);
        // 로컬의 커밋과 파일은 남는다.
        let repo = git2::Repository::open(&folder).unwrap();
        assert_eq!(repo.refname_to_id("refs/heads/main").unwrap(), import.commit);
        assert!(folder.join("가져온.md").is_file());

        // 로컬에 올리지 않은 커밋이 앞에 있으면 그것까지 가게 되므로 올리지 않는다.
        let t2 = TempDir::new();
        let remote2 = t2.path().join("remote.git");
        remote_with_commit(&remote2, &[("메모.md", "원격")]);
        let base2 = t2.path().join("Mindleaf");
        let to2 = target(&base2, remote2.to_str().unwrap());
        let folder2 = prepare(&to2).unwrap();
        t2.file("Mindleaf/octocat/mindleaf-notes/a.md", b"a");
        commit_import(&folder2, &["a.md".to_string()], &to2).unwrap();
        t2.file("Mindleaf/octocat/mindleaf-notes/b.md", b"b");
        let second = commit_import(&folder2, &["b.md".to_string()], &to2).unwrap();
        let before = main_of(&remote2);
        assert!(push_import(&folder2, &second, &to2).is_err());
        assert_eq!(main_of(&remote2), before);

        // 원격 main이 지워졌거나 부모보다 앞으로 되감겨도 올리지 않는다(올리는 연결에서 원격의 값을 다시 본다).
        let t3 = TempDir::new();
        let remote3 = t3.path().join("remote.git");
        remote_with_commit(&remote3, &[("메모.md", "원격")]);
        let base3 = t3.path().join("Mindleaf");
        let to3 = target(&base3, remote3.to_str().unwrap());
        let folder3 = prepare(&to3).unwrap();
        t3.file("Mindleaf/octocat/mindleaf-notes/a.md", b"a");
        let import = commit_import(&folder3, &["a.md".to_string()], &to3).unwrap();
        git2::Repository::open_bare(&remote3).unwrap().find_reference("refs/heads/main").unwrap().delete().unwrap();
        assert!(push_import(&folder3, &import, &to3).is_err());
        assert!(git2::Repository::open_bare(&remote3).unwrap().find_reference("refs/heads/main").is_err());
    }

    #[test]
    fn an_import_is_not_undone_once_main_has_moved_on() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        t.file("Mindleaf/octocat/mindleaf-notes/가져온.md", b"g");
        let import = commit_import(&folder, &["가져온.md".to_string()], &to).unwrap();
        // 다른 작업이 그 위에 커밋했다.
        let repo = git2::Repository::open(&folder).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        let who = git2::Signature::now("other", "o@example.com").unwrap();
        let next = repo.commit(Some("refs/heads/main"), &who, &who, "다음", &head.tree().unwrap(), &[&head]).unwrap();

        assert!(undo_import(&folder, &import).is_err());
        assert_eq!(repo.refname_to_id("refs/heads/main").unwrap(), next);
        assert!(repo.index().unwrap().get_path(Path::new("가져온.md"), 0).is_some());
    }

    #[test]
    fn places_the_repository_already_knows_are_never_committed_over() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        let repo = git2::Repository::open(&folder).unwrap();
        // main에 있지만 작업 폴더에서 지운 파일과 인덱스에만 있는 파일.
        fs::remove_file(folder.join("메모.md")).unwrap();
        fs::write(folder.join("스테이징.md"), "s").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("스테이징.md")).unwrap();
        index.write().unwrap();
        fs::remove_file(folder.join("스테이징.md")).unwrap();
        let mut tracked = tracked_paths(&folder).unwrap();
        tracked.sort();
        tracked.dedup();
        assert_eq!(tracked, ["메모.md", "스테이징.md"]);

        let before = repo.refname_to_id("refs/heads/main").unwrap();
        t.file("Mindleaf/octocat/mindleaf-notes/메모.md", b"local");
        assert!(commit_import(&folder, &["메모.md".to_string()], &to).is_err());
        // 파일 `메모.md`의 자리에 폴더를 두고 그 안의 파일을 커밋하려 해도 멈춘다(파일을 폴더로 바꾸지 않는다).
        fs::remove_file(folder.join("메모.md")).unwrap();
        t.file("Mindleaf/octocat/mindleaf-notes/메모.md/새.md", b"n");
        assert!(commit_import(&folder, &["메모.md/새.md".to_string()], &to).is_err());
        assert_eq!(repo.refname_to_id("refs/heads/main").unwrap(), before);
    }

    #[test]
    #[cfg(unix)]
    fn a_commit_whose_index_cannot_be_written_does_not_stay_on_main() {
        use std::os::unix::fs::PermissionsExt;
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        let before = git2::Repository::open(&folder).unwrap().refname_to_id("refs/heads/main").unwrap();
        t.file("Mindleaf/octocat/mindleaf-notes/가져온.md", b"g");
        // 인덱스 잠금 파일을 만들 수 없게 한다(커밋의 객체·참조 쓰기는 그 아래 폴더라 된다).
        let git_dir = folder.join(".git");
        fs::set_permissions(&git_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let failed = commit_import(&folder, &["가져온.md".to_string()], &to);
        fs::set_permissions(&git_dir, fs::Permissions::from_mode(0o755)).unwrap();
        // 인덱스를 되돌리는 쓰기도 막혀 되돌리기 실패로 알린다. main은 커밋 전으로 돌아왔다.
        assert!(failed.is_err_and(|e| UndoFailed::is(&e)));
        assert_eq!(git2::Repository::open(&folder).unwrap().refname_to_id("refs/heads/main").unwrap(), before);
    }

    #[test]
    fn undoing_the_import_puts_the_folder_back_as_it_was() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        remote_with_commit(&remote, &[("메모.md", "원격")]);
        let base = t.path().join("Mindleaf");
        let to = target(&base, remote.to_str().unwrap());
        let folder = prepare(&to).unwrap();
        let repo = git2::Repository::open(&folder).unwrap();
        let before = repo.refname_to_id("refs/heads/main").unwrap();

        t.file("Mindleaf/octocat/mindleaf-notes/가져온.md", b"g");
        let import = commit_import(&folder, &["가져온.md".to_string()], &to).unwrap();
        undo_import(&folder, &import).unwrap();
        fs::remove_file(folder.join("가져온.md")).unwrap();
        assert_eq!(repo.refname_to_id("refs/heads/main").unwrap(), before);
        assert!(repo.index().unwrap().get_path(Path::new("가져온.md"), 0).is_none());
        assert!(repo.statuses(None).unwrap().is_empty());
    }

    #[test]
    fn the_first_push_leaves_no_temporary_ref_and_keeps_other_refs() {
        let t = TempDir::new();
        let remote = t.path().join("remote.git");
        git2::Repository::init_bare(&remote).unwrap();
        let base = t.path().join("Mindleaf");
        let folder = base.join("octocat/mindleaf-notes");
        let repo = git2::Repository::init(&folder).unwrap();
        repo.remote("origin", remote.to_str().unwrap()).unwrap();
        let first = commit_welcome(&repo, &target(&base, remote.to_str().unwrap())).unwrap();
        // 누군가 쓰던 같은 모양의 참조는 덮거나 지우지 않는다.
        repo.reference("refs/mindleaf/first-commit", first, false, "다른 것").unwrap();

        prepare(&target(&base, remote.to_str().unwrap())).unwrap();
        let mut left: Vec<String> =
            repo.references_glob("refs/mindleaf/*").unwrap().map(|r| r.unwrap().name().unwrap().to_string()).collect();
        left.sort();
        assert_eq!(left, ["refs/mindleaf/first-commit"]);
        assert_eq!(commit_count(&remote), 1);
    }
}

