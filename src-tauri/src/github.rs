//! GitHub와의 통신: 기기 코드 로그인(OAuth device flow), 계정 조회, 노트 저장소 찾기·만들기.
//! 응답을 보고 다음 동작을 정하는 부분(`poll_outcome`, `repo_decision`, `create_decision`)은 통신과 떼어 둔다.

use serde::Deserialize;
use std::time::Duration;

/// GitHub에 등록한 OAuth 앱(기기 코드 사용)의 클라이언트 ID. 비밀이 아니다. 비어 있으면 연결은 '연결하지 못함'으로 실패한다.
pub const CLIENT_ID: &str = "24b94ddaa010c5e3d22f";
/// 노트 저장소 이름. 이 앱을 쓰는 모든 사람에게 같다(정식 이름은 나중에 정한다).
pub const REPO_NAME: &str = "vaults-test";
/// 요청하는 권한. 그 계정의 모든 저장소에 닿지만 앱은 `REPO_NAME`만 건드린다.
const SCOPE: &str = "repo";

/// 이만큼 아무 응답이 없으면 실패로 본다(읽기·쓰기·연결 각각). 전체 시간 제한은 없다.
const NO_RESPONSE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct DeviceCode {
    pub device_code: String,
    /// 사용자가 GitHub 페이지에 넣는 코드(`WDJB-MJHT` 모양).
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    /// 기다리기 요청 사이의 최소 간격(초).
    pub interval: u64,
}

/// 기다리기 요청 한 번의 결과.
#[derive(Debug, PartialEq, Eq)]
pub enum PollOutcome {
    /// 아직 승인하지 않았다. 같은 간격으로 다시 묻는다.
    Pending,
    /// 너무 자주 물었다. 간격을 늘린다(GitHub가 새 간격을 주면 그 값, 아니면 5초 더).
    SlowDown(Option<u64>),
    Denied,
    Expired,
    Token(String),
    /// 네트워크·그 밖의 실패.
    Failed,
}

/// 기다리기 응답(상태 코드와 본문)을 가른다. GitHub는 대기·거절·만료도 200과 `error` 필드로 준다.
pub fn poll_outcome(status: u16, body: &str) -> PollOutcome {
    #[derive(Deserialize)]
    struct Reply {
        access_token: Option<String>,
        error: Option<String>,
        interval: Option<u64>,
    }
    if status != 200 {
        return PollOutcome::Failed;
    }
    let Ok(reply) = serde_json::from_str::<Reply>(body) else { return PollOutcome::Failed };
    if let Some(token) = reply.access_token.filter(|t| !t.is_empty()) {
        return PollOutcome::Token(token);
    }
    match reply.error.as_deref() {
        Some("authorization_pending") => PollOutcome::Pending,
        Some("slow_down") => PollOutcome::SlowDown(reply.interval),
        Some("access_denied") => PollOutcome::Denied,
        Some("expired_token") => PollOutcome::Expired,
        _ => PollOutcome::Failed,
    }
}

/// 저장소 조회 결과로 정한 다음 동작.
#[derive(Debug, PartialEq, Eq)]
pub enum RepoDecision {
    /// 비공개로 이미 있다. 새로 만들지 않고 그것을 쓴다.
    Use,
    /// 없다. 비공개로 만든다.
    Create,
    /// 공개로 이미 있다. 내려받거나 올리지 않고 멈춘다.
    Public,
    Failed,
}

pub fn repo_decision(status: u16, body: &str) -> RepoDecision {
    #[derive(Deserialize)]
    struct Repo {
        private: bool,
    }
    match status {
        200 => match serde_json::from_str::<Repo>(body) {
            Ok(Repo { private: true }) => RepoDecision::Use,
            Ok(Repo { private: false }) => RepoDecision::Public,
            Err(_) => RepoDecision::Failed,
        },
        404 => RepoDecision::Create,
        _ => RepoDecision::Failed,
    }
}

/// 저장소 만들기 결과.
#[derive(Debug, PartialEq, Eq)]
pub enum CreateDecision {
    Created,
    /// 그사이 같은 이름이 생겼다(422). 다시 조회해 같은 규칙으로 정한다.
    LookUpAgain,
    Failed,
}

pub fn create_decision(status: u16) -> CreateDecision {
    match status {
        201 => CreateDecision::Created,
        422 => CreateDecision::LookUpAgain,
        _ => CreateDecision::Failed,
    }
}

/// 통신 결과의 실패.
#[derive(Debug, PartialEq, Eq)]
pub enum GithubError {
    /// 네트워크·응답 없음·그 밖(클라이언트 ID가 비어 있을 때 포함).
    Failed,
    /// 계정에 공개 저장소 `REPO_NAME`이 이미 있다.
    PublicRepo,
}

/// 로그인한 계정.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct Account {
    pub login: String,
    pub id: u64,
}

impl Account {
    /// 커밋에 쓰는 GitHub의 noreply 주소.
    pub fn noreply_email(&self) -> String {
        format!("{}+{}@users.noreply.github.com", self.id, self.login)
    }

    /// 노트 저장소를 내려받는 주소. 로그인 정보가 들어가지 않는다.
    pub fn repo_url(&self) -> String {
        format!("https://github.com/{}/{REPO_NAME}.git", self.login)
    }
}

/// 상태 코드가 무엇이든 응답을 받아 본다(오류 판단은 위의 함수가 한다). 응답 없음 30초.
fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_resolve(Some(NO_RESPONSE))
        .timeout_connect(Some(NO_RESPONSE))
        .timeout_per_read(Some(NO_RESPONSE))
        .timeout_per_write(Some(NO_RESPONSE))
        .user_agent("C2Kim Notes")
        .build()
        .new_agent()
}

fn reply(result: Result<ureq::http::Response<ureq::Body>, ureq::Error>) -> Result<(u16, String), GithubError> {
    let mut response = result.map_err(|_| GithubError::Failed)?;
    let status = response.status().as_u16();
    let body = response.body_mut().read_to_string().map_err(|_| GithubError::Failed)?;
    Ok((status, body))
}

/// 기기 코드를 받는다. 이 코드를 사용자가 GitHub 페이지에 넣고 승인한다.
pub fn request_device_code() -> Result<DeviceCode, GithubError> {
    if CLIENT_ID.is_empty() {
        return Err(GithubError::Failed);
    }
    let sent = agent()
        .post("https://github.com/login/device/code")
        .header("Accept", "application/json")
        .send_form([("client_id", CLIENT_ID), ("scope", SCOPE)]);
    let (status, body) = reply(sent)?;
    if status != 200 {
        return Err(GithubError::Failed);
    }
    serde_json::from_str(&body).map_err(|_| GithubError::Failed)
}

/// 승인됐는지 한 번 묻는다.
pub fn poll_token(device_code: &str) -> PollOutcome {
    let sent = agent().post("https://github.com/login/oauth/access_token").header("Accept", "application/json").send_form([
        ("client_id", CLIENT_ID),
        ("device_code", device_code),
        ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
    ]);
    match reply(sent) {
        Ok((status, body)) => poll_outcome(status, &body),
        Err(_) => PollOutcome::Failed,
    }
}

fn api_get(token: &str, path: &str) -> Result<(u16, String), GithubError> {
    reply(
        agent()
            .get(&format!("https://api.github.com{path}"))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("Authorization", &format!("Bearer {token}"))
            .call(),
    )
}

/// 로그인한 계정의 이름과 번호.
pub fn account(token: &str) -> Result<Account, GithubError> {
    match api_get(token, "/user")? {
        (200, body) => serde_json::from_str(&body).map_err(|_| GithubError::Failed),
        _ => Err(GithubError::Failed),
    }
}

/// 계정에 비공개 노트 저장소가 있게 한다: 없으면 비공개로 만들고, 비공개로 있으면 그대로, 공개로 있으면 `PublicRepo`.
pub fn ensure_repo(token: &str, account: &Account) -> Result<(), GithubError> {
    let look_up = || {
        let (status, body) = api_get(token, &format!("/repos/{}/{REPO_NAME}", account.login))?;
        Ok::<_, GithubError>(repo_decision(status, &body))
    };
    let decided = |decision| match decision {
        RepoDecision::Use => Ok(true),
        RepoDecision::Create => Ok(false),
        RepoDecision::Public => Err(GithubError::PublicRepo),
        RepoDecision::Failed => Err(GithubError::Failed),
    };
    if decided(look_up()?)? {
        return Ok(());
    }
    let created = reply(
        agent()
            .post("https://api.github.com/user/repos")
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("Authorization", &format!("Bearer {token}"))
            .send_json(serde_json::json!({ "name": REPO_NAME, "private": true })),
    )?;
    match create_decision(created.0) {
        CreateDecision::Created => Ok(()),
        // 그사이 생겼으면 다시 조회해 같은 규칙으로 정한다. 그래도 없다면 실패다.
        CreateDecision::LookUpAgain => decided(look_up()?)?.then_some(()).ok_or(GithubError::Failed),
        CreateDecision::Failed => Err(GithubError::Failed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn poll_replies_are_sorted_into_wait_slow_down_denied_expired_and_token() {
        assert_eq!(poll_outcome(200, r#"{"error":"authorization_pending"}"#), PollOutcome::Pending);
        assert_eq!(poll_outcome(200, r#"{"error":"slow_down","interval":10}"#), PollOutcome::SlowDown(Some(10)));
        assert_eq!(poll_outcome(200, r#"{"error":"slow_down"}"#), PollOutcome::SlowDown(None));
        assert_eq!(poll_outcome(200, r#"{"error":"access_denied"}"#), PollOutcome::Denied);
        assert_eq!(poll_outcome(200, r#"{"error":"expired_token"}"#), PollOutcome::Expired);
        assert_eq!(
            poll_outcome(200, r#"{"access_token":"gho_abc","token_type":"bearer","scope":"repo"}"#),
            PollOutcome::Token("gho_abc".into())
        );
        for (status, body) in [
            (200, r#"{"error":"incorrect_client_credentials"}"#),
            (200, r#"{"error":"device_flow_disabled"}"#),
            (200, "<html>"),
            (200, r#"{"access_token":""}"#),
            (500, r#"{"access_token":"gho_abc"}"#),
        ] {
            assert_eq!(poll_outcome(status, body), PollOutcome::Failed, "{status} {body}");
        }
    }

    #[test]
    fn repo_lookup_uses_private_creates_missing_and_stops_on_public() {
        assert_eq!(repo_decision(200, r#"{"name":"vaults-test","private":true}"#), RepoDecision::Use);
        assert_eq!(repo_decision(200, r#"{"name":"vaults-test","private":false}"#), RepoDecision::Public);
        assert_eq!(repo_decision(404, r#"{"message":"Not Found"}"#), RepoDecision::Create);
        assert_eq!(repo_decision(200, "{}"), RepoDecision::Failed);
        assert_eq!(repo_decision(401, "{}"), RepoDecision::Failed);
        assert_eq!(repo_decision(500, ""), RepoDecision::Failed);
    }

    #[test]
    fn repo_creation_looks_up_again_when_the_name_appeared_meanwhile() {
        assert_eq!(create_decision(201), CreateDecision::Created);
        assert_eq!(create_decision(422), CreateDecision::LookUpAgain);
        assert_eq!(create_decision(403), CreateDecision::Failed);
    }

    #[test]
    fn the_repo_url_carries_no_credentials_and_commits_use_the_noreply_address() {
        let account = Account { login: "octocat".into(), id: 583231 };
        assert_eq!(account.repo_url(), "https://github.com/octocat/vaults-test.git");
        assert_eq!(account.noreply_email(), "583231+octocat@users.noreply.github.com");
    }
}
