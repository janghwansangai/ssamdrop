// 연결할 쌤드롭 주소 — 사이드바는 한 번에 쌤드롭 서버 하나에 연결함.
//
// - 처음 켜면 '연결할 쌤드롭 주소' 화면(web/connect.html)에서 주소를 받음.
//   쌤드롭 사이트의 [사이드바로 열기](ssamdrop://connect?url=…)를 누르면 주소가 저절로 들어감.
// - https 주소만 받고, 연결하기 전에 그 주소의 /api/hello로 쌤드롭 서버가 맞는지 확인함.
// - 사이드바 명령은 연결한 그 주소에서만 부를 수 있음 (프로그램을 켤 때 그 주소 하나만 허용).
//   다른 주소로 바꾸면 프로그램을 다시 켜서, 예전 주소의 허용이 남지 않게 함.

use serde::Serialize;
use std::time::Duration;

/// 0.1.x를 쓰던 PC가 이어받는 예전 주소 (새로 설치한 PC는 이 주소를 쓰지 않음)
pub const LEGACY_URL: &str = "https://ssamdrop.janhan97.workers.dev";

/// 확인에 쓰는 시간 한도
const TIMEOUT: Duration = Duration::from_secs(12);
/// /api/hello 응답 크기 한도
const MAX_HELLO: usize = 64 * 1024;

/// 개발용(tauri dev)에서만: 내 컴퓨터의 쌤드롭(http://localhost:5173)에도 연결할 수 있게
fn dev_local(u: &url::Url) -> bool {
  cfg!(debug_assertions) && u.scheme() == "http" && matches!(u.host_str(), Some("localhost" | "127.0.0.1"))
}

/// 붙여 넣은 글 → 주소. 'ssamdrop.kim.workers.dev'처럼 https:// 없이 넣어도 됨
pub fn parse_input(raw: &str) -> Result<url::Url, String> {
  let t = raw.trim().trim_end_matches(['.', '。']);
  if t.is_empty() {
    return Err("주소를 넣어 주세요.".into());
  }
  if t.len() > 500 || t.chars().any(char::is_whitespace) {
    return Err("주소가 올바르지 않아요. 주소만 붙여 넣어 주세요.".into());
  }
  let with_scheme = if t.contains("://") {
    t.to_string()
  } else if cfg!(debug_assertions) && (t.starts_with("localhost") || t.starts_with("127.0.0.1")) {
    format!("http://{t}")
  } else {
    format!("https://{t}")
  };
  let u =
    url::Url::parse(&with_scheme).map_err(|_| "주소가 올바르지 않아요. 예) ssamdrop.kim.workers.dev".to_string())?;
  if u.scheme() != "https" && !dev_local(&u) {
    return Err("https로 시작하는 주소만 연결할 수 있어요.".into());
  }
  if u.host_str().is_none_or(|h| !h.contains('.') && !dev_local(&u)) {
    return Err("주소가 올바르지 않아요. 예) ssamdrop.kim.workers.dev".into());
  }
  if !u.username().is_empty() || u.password().is_some() {
    return Err("주소가 올바르지 않아요.".into());
  }
  Ok(u)
}

/// 주소의 앞부분만 (https://ssamdrop.kim.workers.dev) — 화면·설정에 쓰는 모양
pub fn origin_of(u: &url::Url) -> String {
  u.origin().ascii_serialization()
}

/// 'https://ssamdrop.kim.workers.dev' → url (설정에 저장된 값 읽기, https만)
pub fn parse_origin(s: &str) -> Option<url::Url> {
  let u = url::Url::parse(s).ok()?;
  if u.scheme() != "https" && !dev_local(&u) {
    return None;
  }
  url::Url::parse(&format!("{}/", origin_of(&u))).ok()
}

/// 확인한 쌤드롭 서버
#[derive(Serialize, Clone, Debug)]
pub struct ServerInfo {
  /// https://ssamdrop.kim.workers.dev
  pub origin: String,
  /// ssamdrop.kim.workers.dev
  pub label: String,
  /// 그 서버의 쌤드롭 버전 (예전 서버면 빈 글)
  pub version: String,
}

fn client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .timeout(TIMEOUT)
    .user_agent(concat!("SsamDropSidebar/", env!("CARGO_PKG_VERSION")))
    // 짧은 주소(bit.ly 등)가 쌤드롭으로 넘겨 주면 따라감 — https로만
    .redirect(reqwest::redirect::Policy::custom(|a| {
      if a.previous().len() >= 5 || a.url().scheme() != "https" {
        a.stop()
      } else {
        a.follow()
      }
    }))
    .build()
    .map_err(|_| "인터넷 연결을 준비하지 못했어요.".to_string())
}

const NET_ERROR: &str = "이 주소에 연결할 수 없어요. 주소가 맞는지, 인터넷이 되는지 확인해 주세요.";
const NOT_SSAMDROP: &str = "쌤드롭 서버가 아닌 것 같아요. 강사님이 알려 준 주소를 다시 확인해 주세요.";

/// 그 주소가 쌤드롭 서버인지 확인. 짧은 주소였으면 넘겨 준 곳(실제 쌤드롭 주소)을 돌려줌
pub async fn check(input: &url::Url) -> Result<ServerInfo, String> {
  let http = client()?;
  let mut origin = url::Url::parse(&format!("{}/", origin_of(input))).map_err(|e| e.to_string())?;
  // 주소 뒤에 길이 붙어 있으면 짧은 주소일 수 있음 → 어디로 넘겨 주는지 먼저 따라가 봄
  if input.path() != "/" || input.query().is_some() {
    if let Ok(res) = http.get(input.clone()).send().await {
      let end = res.url().clone();
      if end.scheme() == "https" || dev_local(&end) {
        origin = url::Url::parse(&format!("{}/", origin_of(&end))).map_err(|e| e.to_string())?;
      }
    }
  }
  let label =
    origin.host_str().unwrap_or_default().to_string() + &origin.port().map(|p| format!(":{p}")).unwrap_or_default();
  let info = ServerInfo { origin: origin_of(&origin), label, version: String::new() };
  // 예전부터 쓰던 쌤드롭(0.1.x)은 확인 주소가 없어도 그대로 연결
  if info.origin == LEGACY_URL {
    return Ok(info);
  }
  let hello = origin.join("api/hello").map_err(|e| e.to_string())?;
  let res = http.get(hello).send().await.map_err(|_| NET_ERROR.to_string())?;
  if !res.status().is_success() || res.url().origin() != origin.origin() {
    return Err(NOT_SSAMDROP.into());
  }
  if res.content_length().is_some_and(|n| n as usize > MAX_HELLO) {
    return Err(NOT_SSAMDROP.into());
  }
  let body = res.bytes().await.map_err(|_| NET_ERROR.to_string())?;
  if body.len() > MAX_HELLO {
    return Err(NOT_SSAMDROP.into());
  }
  let v: serde_json::Value = serde_json::from_slice(&body).map_err(|_| NOT_SSAMDROP.to_string())?;
  if v.get("app").and_then(|a| a.as_str()) != Some("ssamdrop") {
    return Err(NOT_SSAMDROP.into());
  }
  let version = v.get("version").and_then(|x| x.as_str()).unwrap_or_default().chars().take(20).collect();
  Ok(ServerInfo { version, ..info })
}

/// ssamdrop://connect?url=https%3A%2F%2F… → 연결할 주소
pub fn parse_deep_link(link: &url::Url) -> Option<url::Url> {
  if link.scheme() != "ssamdrop" {
    return None;
  }
  let action = link.host_str().unwrap_or_else(|| link.path().trim_matches('/'));
  if action != "connect" {
    return None;
  }
  let raw = link.query_pairs().find(|(k, _)| k == "url").map(|(_, v)| v.into_owned())?;
  parse_input(&raw).ok()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn accepts_https_and_bare_hosts() {
    assert_eq!(parse_input("ssamdrop.kim.workers.dev").unwrap().as_str(), "https://ssamdrop.kim.workers.dev/");
    assert_eq!(
      origin_of(&parse_input(" https://ssamdrop.kim.workers.dev/admin ").unwrap()),
      "https://ssamdrop.kim.workers.dev"
    );
    assert_eq!(parse_input("bit.ly/our-drop").unwrap().path(), "/our-drop");
  }

  #[test]
  fn rejects_unsafe_addresses() {
    assert!(parse_input("").is_err());
    assert!(parse_input("http://ssamdrop.kim.workers.dev").is_err());
    assert!(parse_input("ftp://ssamdrop.kim.workers.dev").is_err());
    assert!(parse_input("javascript:alert(1)").is_err());
    assert!(parse_input("https://user:pw@ssamdrop.kim.workers.dev").is_err());
    assert!(parse_input("ssamdrop").is_err());
    assert!(parse_input("ssamdrop.kim.workers.dev 그리고").is_err());
    assert!(parse_origin("http://ssamdrop.kim.workers.dev").is_none());
    assert!(parse_origin("file:///etc/passwd").is_none());
  }

  #[test]
  fn reads_deep_links() {
    let link = url::Url::parse("ssamdrop://connect?url=https%3A%2F%2Fssamdrop.kim.workers.dev").unwrap();
    assert_eq!(origin_of(&parse_deep_link(&link).unwrap()), "https://ssamdrop.kim.workers.dev");
    let other = url::Url::parse("ssamdrop://run?url=https%3A%2F%2Fssamdrop.kim.workers.dev").unwrap();
    assert!(parse_deep_link(&other).is_none());
    let http = url::Url::parse("ssamdrop://connect?url=http%3A%2F%2Fevil.example").unwrap();
    assert!(parse_deep_link(&http).is_none());
    let wrong = url::Url::parse("https://connect?url=https%3A%2F%2Fssamdrop.kim.workers.dev").unwrap();
    assert!(parse_deep_link(&wrong).is_none());
  }
}
