// 내 연수 서버 만들기 · 내 서버도 새 버전으로
//
// 선생님이 만든 Cloudflare 계정(무료)에, 이 프로그램 안에 든 쌤드롭 서버 꾸러미(server/)를 올림.
// - 열쇠(API 토큰)는 이 PC의 암호 보관함(맥 키체인 / 윈도우 자격 증명 관리자)에만 저장. 화면(웹)에는 돌려주지 않음.
// - 관리자 암호는 Cloudflare의 비밀값으로만 보내고 어디에도 저장하지 않음.
// - 쌤드롭 개발자에게는 아무것도 가지 않음. Cloudflare API(api.cloudflare.com)와 선생님 서버 주소로만 연결함.
//
// 올리는 순서 (Cloudflare의 wrangler deploy와 같은 순서·형식):
//   ① workers.dev 주소 이름 정하기(없을 때만) ② 화면 파일 올리기 ③ 서버 코드 올리기(+비밀값·Durable Objects 이주)
//   ④ workers.dev 주소 켜기 ⑤ 새 주소가 열리는지 확인

use crate::dock;
use crate::server;
use crate::settings::{self, MyServer};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const API: &str = "https://api.cloudflare.com/client/v4";
/// 암호 보관함에서 이 프로그램 칸의 이름 = 앱 식별자 (시작할 때 정함 — 이름이 다른 시험용 사본은 자기 칸을 씀)
static KEYCHAIN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
const KEYCHAIN_DEFAULT: &str = "kr.hwansang.ssamdrop.sidebar";
/// 쌤드롭 서버로 볼 Worker를 찾을 때 살펴볼 최대 Worker 수
const MAX_SCRIPTS: usize = 60;
const TOKEN_USER: &str = "cloudflare-token";
/// workers.dev 주소 이름 규칙 (Cloudflare와 같음)
const SUB_MAX: usize = 63;

// ───────── 암호 보관함 ─────────

pub fn init_keychain(identifier: &str) {
  let _ = KEYCHAIN.set(identifier.to_string());
}

fn entry(user: &str) -> Result<keyring::Entry, String> {
  let service = KEYCHAIN.get().map(String::as_str).unwrap_or(KEYCHAIN_DEFAULT);
  keyring::Entry::new(service, user).map_err(|_| "이 PC의 암호 보관함을 열 수 없어요.".to_string())
}

fn secret_get(user: &str) -> Option<String> {
  entry(user).ok()?.get_password().ok().filter(|s| !s.is_empty())
}

fn secret_set(user: &str, value: &str) -> Result<(), String> {
  entry(user)?.set_password(value).map_err(|_| "이 PC의 암호 보관함에 저장하지 못했어요.".to_string())
}

fn secret_delete(user: &str) {
  if let Ok(e) = entry(user) {
    let _ = e.delete_credential();
  }
}

fn update_key_user(origin: &str) -> String {
  format!("update-key {origin}")
}

/// 영문·숫자로 된 임의 문자열 (서버 비밀값용)
fn random_text(len: usize) -> Result<String, String> {
  const ABC: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let mut buf = vec![0u8; len];
  getrandom::fill(&mut buf).map_err(|_| "임의 값을 만들지 못했어요.".to_string())?;
  // 256 = 57*4 + 28 → 228 미만만 써서 고르게
  let mut out = String::with_capacity(len);
  let mut i = 0;
  while out.len() < len {
    if i == buf.len() {
      getrandom::fill(&mut buf).map_err(|_| "임의 값을 만들지 못했어요.".to_string())?;
      i = 0;
    }
    let b = buf[i] as usize;
    i += 1;
    if b < ABC.len() * 4 {
      out.push(ABC[b % ABC.len()] as char);
    }
  }
  Ok(out)
}

// ───────── 서버 꾸러미 (scripts/pack-server.mjs가 만듦) ─────────

#[derive(Deserialize, Clone)]
struct Bundle {
  version: String,
  script_name: String,
  compatibility_date: String,
  #[serde(default)]
  compatibility_flags: Vec<String>,
  main_module: String,
  modules: Vec<Module>,
  durable_objects: Vec<DoBinding>,
  migrations: Vec<Value>,
  assets_config: AssetsConfig,
  assets: Vec<Asset>,
}

#[derive(Deserialize, Clone)]
struct Module {
  name: String,
  #[serde(rename = "type")]
  kind: String,
}

#[derive(Deserialize, Clone)]
struct DoBinding {
  name: String,
  class_name: String,
}

#[derive(Deserialize, Clone)]
struct AssetsConfig {
  not_found_handling: String,
  run_worker_first: Value,
  #[serde(rename = "_headers")]
  headers: Option<String>,
  #[serde(rename = "_redirects")]
  redirects: Option<String>,
}

#[derive(Deserialize, Clone)]
struct Asset {
  path: String,
  file: String,
  hash: String,
  size: u64,
}

fn bundle_dir(app: &AppHandle) -> Option<PathBuf> {
  app.path().resource_dir().ok().map(|d| d.join("server"))
}

fn load_bundle(app: &AppHandle) -> Result<(Bundle, PathBuf), String> {
  let dir = bundle_dir(app).ok_or("서버 꾸러미를 찾을 수 없어요.")?;
  let text = std::fs::read_to_string(dir.join("server.json"))
    .map_err(|_| "이 프로그램에 서버 꾸러미가 들어 있지 않아요. 새 버전 프로그램을 받아 주세요.".to_string())?;
  let b: Bundle = serde_json::from_str(&text).map_err(|_| "서버 꾸러미가 손상됐어요.".to_string())?;
  if !valid_script_name(&b.script_name) {
    return Err("서버 꾸러미가 손상됐어요.".into());
  }
  Ok((b, dir))
}

/// 꾸러미 안의 파일만 (../ 등으로 밖을 가리키지 못하게)
fn read_inside(dir: &std::path::Path, rel: &str) -> Result<Vec<u8>, String> {
  if rel.is_empty() || rel.starts_with('/') || rel.split('/').any(|p| p == ".." || p.is_empty()) {
    return Err("서버 꾸러미가 손상됐어요.".into());
  }
  std::fs::read(dir.join(rel)).map_err(|_| "서버 꾸러미가 손상됐어요.".to_string())
}

fn valid_script_name(s: &str) -> bool {
  !s.is_empty() && s.len() <= 63 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// workers.dev 주소 이름: 영어 소문자·숫자·-(처음과 끝은 안 됨), 63자까지
pub fn valid_subdomain(s: &str) -> bool {
  let b = s.as_bytes();
  !b.is_empty()
    && b.len() <= SUB_MAX
    && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
    && b[0] != b'-'
    && b[b.len() - 1] != b'-'
}

fn mime_of(path: &str) -> &'static str {
  let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
  match ext.as_str() {
    "html" => "text/html",
    "js" | "mjs" => "application/javascript",
    "css" => "text/css",
    "json" => "application/json",
    "webmanifest" => "application/manifest+json",
    "svg" => "image/svg+xml",
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    "ico" => "image/x-icon",
    "woff2" => "font/woff2",
    "woff" => "font/woff",
    "txt" => "text/plain",
    _ => "application/null",
  }
}

// ───────── Cloudflare API ─────────

#[derive(Deserialize, Default)]
struct Envelope {
  #[serde(default)]
  success: bool,
  #[serde(default)]
  errors: Vec<ApiErr>,
  result: Option<Value>,
}

#[derive(Deserialize)]
struct ApiErr {
  code: i64,
  #[serde(default)]
  message: String,
}

#[derive(Debug)]
struct CfError {
  status: u16,
  codes: Vec<i64>,
  message: String,
}

impl CfError {
  fn net() -> Self {
    Self { status: 0, codes: vec![], message: String::new() }
  }
  fn has(&self, code: i64) -> bool {
    self.codes.contains(&code)
  }
  fn not_found(&self) -> bool {
    self.status == 404
  }
  /// 선생님께 보여 줄 말
  fn explain(&self, doing: &str) -> String {
    if self.status == 0 {
      return format!("{doing} 중에 Cloudflare에 연결하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.");
    }
    if self.status == 401 || self.status == 403 || self.has(10000) || self.has(9109) {
      return "열쇠(API 토큰)가 맞지 않거나 권한이 부족해요. 안내대로 'Workers 스크립트 편집' 권한으로 열쇠를 다시 만들어 넣어 주세요."
        .into();
    }
    if self.status == 429 {
      return format!("{doing} 중에 요청이 많아 잠깐 막혔어요. 1분 뒤에 다시 눌러 주세요.");
    }
    let detail: String = self.message.chars().take(200).collect();
    if detail.is_empty() {
      format!("{doing} 중에 문제가 생겼어요 (Cloudflare {}). 다시 눌러 주세요.", self.status)
    } else {
      format!("{doing} 중에 문제가 생겼어요. Cloudflare 안내: {detail}")
    }
  }
}

#[derive(Clone)]
struct Cf {
  http: reqwest::Client,
  token: String,
  base: String,
}

/// Cloudflare API 주소 — 개발용 빌드에서만 가짜 Cloudflare(점검용)로 바꿀 수 있음
fn api_base() -> String {
  if cfg!(debug_assertions) {
    if let Ok(v) = std::env::var("SSAMDROP_CF_API") {
      return v;
    }
  }
  API.to_string()
}

impl Cf {
  fn new(token: String) -> Result<Self, String> {
    let http = reqwest::Client::builder()
      .timeout(Duration::from_secs(180))
      .user_agent(concat!("SsamDropSidebar/", env!("CARGO_PKG_VERSION")))
      .build()
      .map_err(|_| "인터넷 연결을 준비하지 못했어요.".to_string())?;
    Ok(Self { http, token, base: api_base() })
  }

  fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
    self.http.request(method, format!("{}{path}", self.base)).bearer_auth(&self.token)
  }

  async fn send(rb: reqwest::RequestBuilder) -> Result<Value, CfError> {
    let res = rb.send().await.map_err(|_| CfError::net())?;
    let status = res.status().as_u16();
    let body = res.bytes().await.map_err(|_| CfError::net())?;
    let env: Envelope = serde_json::from_slice(&body).unwrap_or_default();
    if (200..300).contains(&status) && env.success {
      return Ok(env.result.unwrap_or(Value::Null));
    }
    Err(CfError {
      status,
      codes: env.errors.iter().map(|e| e.code).collect(),
      message: env.errors.into_iter().map(|e| e.message).collect::<Vec<_>>().join(" / "),
    })
  }

  async fn get(&self, path: &str) -> Result<Value, CfError> {
    Self::send(self.req(reqwest::Method::GET, path)).await
  }

  async fn json(&self, method: reqwest::Method, path: &str, body: &Value) -> Result<Value, CfError> {
    Self::send(self.req(method, path).json(body)).await
  }

  /// 계정의 workers.dev 이름 (아직 없으면 None)
  async fn subdomain(&self, account: &str) -> Result<Option<String>, CfError> {
    match self.get(&format!("/accounts/{account}/workers/subdomain")).await {
      Ok(v) => Ok(v.get("subdomain").and_then(|s| s.as_str()).filter(|s| !s.is_empty()).map(String::from)),
      Err(e) if e.has(10007) || e.not_found() => Ok(None),
      Err(e) => Err(e),
    }
  }

  /// 계정의 Worker 이름과 마지막으로 바꾼 때
  async fn scripts(&self, account: &str) -> Result<Vec<(String, Option<String>)>, CfError> {
    let v = self.get(&format!("/accounts/{account}/workers/scripts")).await?;
    Ok(
      v.as_array()
        .map(|a| {
          a.iter()
            .filter_map(|s| {
              let id = s.get("id")?.as_str()?.to_string();
              Some((id, s.get("modified_on").and_then(|m| m.as_str()).map(String::from)))
            })
            .collect()
        })
        .unwrap_or_default(),
    )
  }

  /// Worker 하나의 연결 목록 (비밀값은 이름만 옴)
  async fn bindings(&self, account: &str, script: &str) -> Result<Vec<Value>, CfError> {
    let v = self.get(&format!("/accounts/{account}/workers/scripts/{script}/settings")).await?;
    Ok(v.get("bindings").and_then(|b| b.as_array()).cloned().unwrap_or_default())
  }

  /// 이미 올린 쌤드롭이 있으면 그 Durable Objects 이주 표시(migration tag)
  async fn existing(&self, account: &str, script: &str) -> Result<Option<Option<String>>, CfError> {
    match self.get(&format!("/accounts/{account}/workers/services/{script}")).await {
      Ok(v) => {
        Ok(Some(v.pointer("/default_environment/script/migration_tag").and_then(|t| t.as_str()).map(String::from)))
      }
      Err(e) if e.not_found() || e.has(10090) || e.has(10007) => Ok(None),
      Err(e) => Err(e),
    }
  }
}

// ───────── 계정의 쌤드롭 서버 알아보기 ─────────

fn binding_is(b: &Value, ty: &str) -> bool {
  b.get("type").and_then(|t| t.as_str()) == Some(ty)
}

/// 쌤드롭 서버인지: 연수방·등록부 저장소(Durable Objects의 Room·Registry)를 씀
fn is_ssamdrop(bindings: &[Value]) -> bool {
  let class = |c: &str| {
    bindings
      .iter()
      .any(|b| binding_is(b, "durable_object_namespace") && b.get("class_name").and_then(|n| n.as_str()) == Some(c))
  };
  class("Room") && class("Registry")
}

/// 그 이름의 비밀값이 있는지 (UPDATE_KEY가 있으면 사이드바로 만들었거나 바꾼 서버)
fn has_secret(bindings: &[Value], name: &str) -> bool {
  bindings
    .iter()
    .any(|b| binding_is(b, "secret_text") && b.get("name").and_then(|n| n.as_str()) == Some(name))
}

/// 선생님이 직접 넣은 R2 연결 — 새 버전으로 바꿀 때 그대로 다시 넣음 (빼면 R2에 둔 파일이 안 보임)
fn r2_bindings(bindings: &[Value]) -> Vec<Value> {
  bindings
    .iter()
    .filter(|b| binding_is(b, "r2_bucket"))
    .filter_map(|b| {
      let mut o = serde_json::Map::new();
      o.insert("type".into(), json!("r2_bucket"));
      o.insert("name".into(), b.get("name")?.clone());
      o.insert("bucket_name".into(), b.get("bucket_name")?.clone());
      if let Some(j) = b.get("jurisdiction").filter(|j| j.is_string()) {
        o.insert("jurisdiction".into(), j.clone());
      }
      Some(Value::Object(o))
    })
    .collect()
}

/// 새 서버 이름 제안: ssamdrop → ssamdrop-2 → ssamdrop-3 …
fn suggest_name(base: &str, taken: &[String]) -> String {
  if !taken.iter().any(|t| t == base) {
    return base.to_string();
  }
  (2..1000).map(|n| format!("{base}-{n}")).find(|c| !taken.contains(c)).unwrap_or_else(|| format!("{base}-new"))
}

fn token() -> Result<String, String> {
  secret_get(TOKEN_USER).ok_or_else(|| "먼저 Cloudflare 열쇠(API 토큰)를 넣어 주세요.".to_string())
}

fn valid_account(id: &str) -> bool {
  !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

// ───────── 진행 상황 (화면이 0.5초마다 물어봄) ─────────

#[derive(Serialize, Clone, Default)]
pub struct Progress {
  /// 지금 하는 단계 (subdomain · assets · script · address · check · done)
  step: String,
  /// 화면에 보여 줄 말
  text: String,
  /// 화면 파일 올리기: 올린 수 / 전체
  done: usize,
  total: usize,
  running: bool,
  error: Option<String>,
  result: Option<Deployed>,
}

#[derive(Serialize, Clone)]
pub struct Deployed {
  origin: String,
  version: String,
  /// 주소가 아직 열리지 않음 (새 주소는 몇 분 걸릴 수 있음)
  waiting: bool,
}

static RUNNING: AtomicBool = AtomicBool::new(false);
static PROGRESS: Mutex<Option<Progress>> = Mutex::new(None);

fn set_progress(f: impl FnOnce(&mut Progress)) {
  let mut g = PROGRESS.lock().unwrap_or_else(|e| e.into_inner());
  let p = g.get_or_insert_with(Progress::default);
  f(p);
}

fn step(name: &str, text: &str) {
  set_progress(|p| {
    p.step = name.into();
    p.text = text.into();
  });
}

// ───────── 화면이 부르는 명령 (프로그램 안 페이지만: capabilities/local.json) ─────────

#[derive(Serialize)]
pub struct SetupInfo {
  /// 이 PC에 열쇠가 저장돼 있는지 (열쇠 자체는 돌려주지 않음)
  has_token: bool,
  mine: Option<MyServer>,
  /// 이 프로그램에 든 서버 버전
  bundled: Option<String>,
  app_version: String,
}

#[tauri::command]
pub fn desk_setup_info(app: AppHandle) -> SetupInfo {
  SetupInfo {
    has_token: secret_get(TOKEN_USER).is_some(),
    mine: dock::with(&app, |d| d.settings.mine.clone()),
    bundled: load_bundle(&app).ok().map(|(b, _)| b.version),
    app_version: env!("CARGO_PKG_VERSION").into(),
  }
}

#[derive(Serialize)]
pub struct Account {
  id: String,
  name: String,
}

/// 붙여 넣은 열쇠 확인 → 맞으면 암호 보관함에 저장하고 쓸 수 있는 계정 목록을 돌려줌
#[tauri::command]
pub async fn desk_setup_token(app: AppHandle, token: String) -> Result<Vec<Account>, String> {
  let t = token.trim().to_string();
  if t.len() < 20 || t.len() > 200 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
    return Err("열쇠 모양이 올바르지 않아요. Cloudflare에서 보여 준 열쇠를 그대로 복사해 붙여 넣어 주세요.".into());
  }
  let accounts = accounts_for(t.clone()).await?;
  secret_set(TOKEN_USER, &t)?;
  // 브라우저에서 할 일은 끝 — 비켜 준 사이드바를 원래대로
  let a = app.clone();
  let _ = app.run_on_main_thread(move || crate::dock::step_back(&a));
  Ok(accounts)
}

/// 이 PC에 저장한 열쇠로 쓸 수 있는 계정 목록
#[tauri::command]
pub async fn desk_setup_token_accounts() -> Result<Vec<Account>, String> {
  accounts_for(token()?).await
}

async fn accounts_for(token: String) -> Result<Vec<Account>, String> {
  let cf = Cf::new(token)?;
  let list = cf.get("/accounts?per_page=50").await.map_err(|e| e.explain("열쇠 확인"))?;
  let accounts: Vec<Account> = list
    .as_array()
    .map(|a| {
      a.iter()
        .filter_map(|x| {
          let id = x.get("id")?.as_str()?.to_string();
          valid_account(&id).then(|| Account { name: x.get("name").and_then(|n| n.as_str()).unwrap_or("").into(), id })
        })
        .collect()
    })
    .unwrap_or_default();
  if accounts.is_empty() {
    return Err("이 열쇠로 쓸 수 있는 Cloudflare 계정이 없어요. 열쇠를 만들 때 계정을 골랐는지 확인해 주세요.".into());
  }
  Ok(accounts)
}

/// 계정의 쌤드롭 서버 하나
#[derive(Serialize)]
pub struct ServerEntry {
  /// Worker 이름 (주소 맨 앞)
  name: String,
  /// https://이름.주소이름.workers.dev (계정에 주소 이름이 있을 때)
  origin: Option<String>,
  /// 열려 있으면 그 버전
  version: Option<String>,
  /// 마지막으로 바꾼 때 (ISO 시각)
  modified: Option<String>,
  /// 사이드바로 만들었거나 바꾼 서버 (아니면 '직접 올린 서버')
  managed: bool,
  /// 이 PC에 그 서버의 접속 확인 열쇠가 있음
  this_pc: bool,
  /// 사이드바가 지금 연결한 서버
  current: bool,
  /// R2 저장소를 씀
  r2: bool,
}

#[derive(Serialize)]
pub struct AccountState {
  /// 계정의 workers.dev 이름 (없으면 새로 정해야 함)
  subdomain: Option<String>,
  servers: Vec<ServerEntry>,
  /// 계정의 모든 Worker 이름 (새 서버 이름이 겹치지 않게)
  names: Vec<String>,
  /// 새 서버 이름 제안
  suggest: String,
  /// 살펴보지 못한 Worker 수 (설정을 읽지 못했거나 너무 많아서)
  skipped: usize,
}

/// 계정의 쌤드롭 서버 목록 (Worker마다 연결 목록을 보고 고름 · 버전은 각 주소에 물어봄)
#[tauri::command]
pub async fn desk_setup_account(app: AppHandle, account: String) -> Result<AccountState, String> {
  if !valid_account(&account) {
    return Err("계정 정보가 올바르지 않아요.".into());
  }
  let (bundle, _) = load_bundle(&app)?;
  let cf = Cf::new(token()?)?;
  let current = dock::with(&app, |d| d.base.as_ref().map(server::origin_of));
  list_servers(&cf, &account, current, &bundle.script_name, |o| secret_get(&update_key_user(o)).is_some()).await
}

async fn list_servers(
  cf: &Cf,
  account: &str,
  current: Option<String>,
  base_name: &str,
  has_key: impl Fn(&str) -> bool,
) -> Result<AccountState, String> {
  let sub = cf.subdomain(account).await.map_err(|e| e.explain("계정 확인"))?;
  let scripts = cf.scripts(account).await.map_err(|e| e.explain("서버 목록 확인"))?;
  let names: Vec<String> = scripts.iter().map(|s| s.0.clone()).collect();
  let mut skipped = scripts.len().saturating_sub(MAX_SCRIPTS);

  let jobs: Vec<_> = scripts
    .into_iter()
    .take(MAX_SCRIPTS)
    .map(|(name, modified)| {
      let (cf, account) = (cf.clone(), account.to_string());
      tauri::async_runtime::spawn(async move {
        let b = cf.bindings(&account, &name).await;
        (name, modified, b)
      })
    })
    .collect();
  let mut servers = Vec::new();
  for j in jobs {
    let Ok((name, modified, b)) = j.await else {
      skipped += 1;
      continue;
    };
    let Ok(b) = b else {
      skipped += 1;
      continue;
    };
    if !is_ssamdrop(&b) {
      continue;
    }
    let origin = sub.as_ref().map(|s| format!("https://{name}.{s}.workers.dev"));
    servers.push(ServerEntry {
      this_pc: origin.as_deref().is_some_and(&has_key),
      current: origin.is_some() && origin == current,
      managed: has_secret(&b, "UPDATE_KEY"),
      r2: !r2_bindings(&b).is_empty(),
      name,
      origin,
      version: None,
      modified,
    });
  }
  // 버전은 각 주소의 /api/hello에 동시에 물어봄 (열리지 않으면 비워 둠)
  let checks: Vec<_> = servers
    .iter()
    .map(|s| {
      let o = s.origin.clone();
      tauri::async_runtime::spawn(async move {
        let u = url::Url::parse(&o?).ok()?;
        server::check(&u).await.ok().map(|i| i.version).filter(|v| !v.is_empty())
      })
    })
    .collect();
  for (s, c) in servers.iter_mut().zip(checks) {
    s.version = c.await.ok().flatten();
  }
  servers.sort_by(|a, b| b.modified.cmp(&a.modified));
  let suggest = suggest_name(base_name, &names);
  Ok(AccountState { subdomain: sub, servers, names, suggest, skipped })
}

#[derive(Serialize)]
pub struct Live {
  people: u64,
  rooms: u64,
}

/// 내 서버에 지금 접속한 연수생 수 (새 버전으로 바꾸기 전에) — 이 PC에 서버 열쇠가 없으면 None
#[tauri::command]
pub async fn desk_server_live(app: AppHandle, origin: Option<String>) -> Result<Option<Live>, String> {
  let origin = match origin {
    Some(o) => o,
    None => match dock::with(&app, |d| d.settings.mine.clone()) {
      Some(m) => m.origin,
      None => return Ok(None),
    },
  };
  // 그 주소에 둔 열쇠가 있을 때만 (열쇠는 그 주소에만 보냄)
  let Some(key) = secret_get(&update_key_user(&origin)) else { return Ok(None) };
  let http = reqwest::Client::builder()
    .timeout(Duration::from_secs(10))
    .redirect(reqwest::redirect::Policy::none())
    .build()
    .map_err(|e| e.to_string())?;
  let Ok(res) = http.get(format!("{origin}/api/live")).header("X-Ssamdrop-Key", key).send().await else {
    return Ok(None);
  };
  if !res.status().is_success() {
    return Ok(None);
  }
  let v: Value = res.json().await.unwrap_or_default();
  Ok(Some(Live {
    people: v.get("people").and_then(|n| n.as_u64()).unwrap_or(0),
    rooms: v.get("rooms").and_then(|n| n.as_u64()).unwrap_or(0),
  }))
}

/// 이 PC에 저장한 열쇠 지우기 (서버는 그대로)
#[tauri::command]
pub fn desk_setup_forget() {
  secret_delete(TOKEN_USER);
}

/// 설치 제거: 이 PC의 암호 보관함에 둔 쌤드롭 열쇠를 모두 지움 (Cloudflare 열쇠 + 서버마다 둔 새 버전 열쇠)
pub fn forget_all(origins: &[String]) {
  secret_delete(TOKEN_USER);
  for o in origins {
    secret_delete(&update_key_user(o));
  }
}

/// 안내에 필요한 Cloudflare 페이지를 기본 브라우저로 (정해 둔 주소만)
#[tauri::command]
pub fn desk_setup_link(app: AppHandle, which: String, account: Option<String>) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  let url = setup_url(&which, account)?;
  app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
  // 맥에서 사이드바가 브라우저 오른쪽을 가리지 않게 잠깐 비켜 줌 (오른쪽 끝에 마우스를 대면 다시 나옴)
  crate::dock::step_aside(&app);
  Ok(())
}

/// 같은 주소를 글자로 — [주소 복사] (기본 브라우저가 아닌 브라우저에 로그인해 있을 때)
#[tauri::command]
pub fn desk_setup_link_text(which: String) -> Result<String, String> {
  setup_url(&which, None)
}

fn setup_url(which: &str, account: Option<String>) -> Result<String, String> {
  let enc = |s: &str| url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
  Ok(match which {
    "signup" => "https://dash.cloudflare.com/sign-up".to_string(),
    // 'Workers 스크립트 편집 + 계정 설정 읽기' 권한이 미리 채워진 열쇠 만들기 화면 (Cloudflare 공식 템플릿 주소)
    "token" => format!(
      "https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys={}&accountId=*&zoneId=all&name={}",
      enc(r#"[{"key":"workers_scripts","type":"edit"},{"key":"account_settings","type":"read"}]"#),
      enc("쌤드롭 사이드바")
    ),
    "tokens" => "https://dash.cloudflare.com/profile/api-tokens".to_string(),
    "dashboard" => match account.filter(|a| valid_account(a)) {
      Some(a) => format!("https://dash.cloudflare.com/{a}/workers-and-pages"),
      None => "https://dash.cloudflare.com/".to_string(),
    },
    _ => return Err("열 수 없는 주소예요.".into()),
  })
}

#[tauri::command]
pub fn desk_setup_progress() -> Option<Progress> {
  PROGRESS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// 올리기 시작 (뒤에서 진행 — 화면은 desk_setup_progress로 확인)
/// - subdomain: 계정에 workers.dev 이름이 아직 없을 때만 씀
/// - password: 처음 만들 때는 꼭, 새 버전으로 바꿀 때는 바꾸고 싶을 때만
/// - name: 서버(Worker) 이름 — 없으면 꾸러미의 이름(ssamdrop)
/// - create: true = 새로 만들기만(같은 이름이 있으면 멈춤), false = 있는 쌤드롭 바꾸기만
#[tauri::command]
pub fn desk_setup_deploy(
  app: AppHandle,
  account: String,
  subdomain: Option<String>,
  password: Option<String>,
  name: Option<String>,
  create: Option<bool>,
) -> Result<(), String> {
  if !valid_account(&account) {
    return Err("계정 정보가 올바르지 않아요.".into());
  }
  if let Some(p) = &password {
    let n = p.chars().count();
    if !(8..=200).contains(&n) {
      return Err("관리자 암호는 8자 이상으로 정해 주세요.".into());
    }
  }
  if let Some(s) = &subdomain {
    if !valid_subdomain(s) {
      return Err("주소 이름은 영어 소문자·숫자·-(처음과 끝 제외)로 63자까지 정할 수 있어요.".into());
    }
  }
  let (bundle, dir) = load_bundle(&app)?;
  let script = name.unwrap_or_else(|| bundle.script_name.clone());
  if !valid_subdomain(&script) {
    return Err("서버 이름은 영어 소문자·숫자·-(처음과 끝 제외)로 63자까지 정할 수 있어요.".into());
  }
  let token = token()?;
  if RUNNING.swap(true, Ordering::SeqCst) {
    return Err("이미 올리는 중이에요.".into());
  }
  *PROGRESS.lock().unwrap_or_else(|e| e.into_inner()) = Some(Progress { running: true, ..Default::default() });
  tauri::async_runtime::spawn(async move {
    let r = deploy(&app, &bundle, &dir, token, &account, &script, create, subdomain, password).await;
    set_progress(|p| {
      p.running = false;
      match r {
        Ok(d) => {
          p.step = "done".into();
          p.result = Some(d);
        }
        Err(e) => p.error = Some(e),
      }
    });
    RUNNING.store(false, Ordering::SeqCst);
  });
  Ok(())
}

// ───────── 올리기 ─────────

/// 서버에 이미 적용된 이주 표시 → 이번에 보낼 이주 (wrangler와 같은 규칙)
fn migrations_to_send(all: &[Value], current: Option<&str>) -> Result<Option<Value>, String> {
  let tag = |m: &Value| m.get("tag").and_then(|t| t.as_str()).map(String::from);
  let steps = |from: usize| -> Vec<Value> {
    all[from..]
      .iter()
      .map(|m| {
        let mut m = m.clone();
        if let Some(o) = m.as_object_mut() {
          o.remove("tag");
        }
        m
      })
      .collect()
  };
  let Some(last) = all.last().and_then(tag) else { return Ok(None) };
  match current {
    None => Ok(Some(json!({ "new_tag": last, "steps": steps(0) }))),
    Some(cur) => {
      let i = all
        .iter()
        .position(|m| tag(m).as_deref() == Some(cur))
        .ok_or("이 계정의 쌤드롭이 이 프로그램보다 새 버전이에요. 사이드바 프로그램을 먼저 새 버전으로 바꿔 주세요.")?;
      if i + 1 == all.len() {
        Ok(None)
      } else {
        Ok(Some(json!({ "old_tag": cur, "new_tag": last, "steps": steps(i + 1) })))
      }
    }
  }
}

fn jwt_flag(jwt: &str, key: &str) -> bool {
  let Some(mid) = jwt.split('.').nth(1) else { return false };
  let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(mid.trim_end_matches('=')) else {
    return false;
  };
  serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| v.get(key).and_then(|b| b.as_bool())).unwrap_or(false)
}

/// 화면 파일 올리기 → 서버 코드에 붙일 완료 표(jwt)
async fn upload_assets(
  cf: &Cf,
  account: &str,
  script: &str,
  b: &Bundle,
  dir: &std::path::Path,
) -> Result<String, String> {
  let manifest: serde_json::Map<String, Value> =
    b.assets.iter().map(|a| (a.path.clone(), json!({ "hash": a.hash, "size": a.size }))).collect();
  let session = cf
    .json(
      reqwest::Method::POST,
      &format!("/accounts/{account}/workers/scripts/{script}/assets-upload-session"),
      &json!({ "manifest": manifest }),
    )
    .await
    .map_err(|e| e.explain("화면 파일 준비"))?;
  let jwt = session.get("jwt").and_then(|j| j.as_str()).ok_or("화면 파일을 올릴 준비를 하지 못했어요.")?.to_string();
  let buckets: Vec<Vec<String>> =
    session.get("buckets").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
  let total: usize = buckets.iter().map(Vec::len).sum();
  set_progress(|p| {
    p.done = 0;
    p.total = total;
  });
  if total == 0 {
    return Ok(jwt);
  }
  let by_hash: std::collections::HashMap<&str, &Asset> = b.assets.iter().map(|a| (a.hash.as_str(), a)).collect();
  let single = jwt_flag(&jwt, "wrangler_single_asset_uploads");
  let mut completion = String::new();
  let mut sent = 0;
  for bucket in &buckets {
    let mut last = Value::Null;
    for attempt in 0..4 {
      let mut form = reqwest::multipart::Form::new();
      let mut one: Option<(String, Vec<u8>, &str)> = None;
      for h in bucket {
        let a = by_hash.get(h.as_str()).ok_or("화면 파일 목록이 맞지 않아요.")?;
        let bytes = read_inside(&dir.join("assets"), &a.file)?;
        if single {
          one = Some((h.clone(), bytes, mime_of(&a.path)));
          break;
        }
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let part = reqwest::multipart::Part::text(b64)
          .file_name(h.clone())
          .mime_str(mime_of(&a.path))
          .map_err(|e| e.to_string())?;
        form = form.part(h.clone(), part);
      }
      let rb = match one {
        Some((h, bytes, mime)) => cf
          .http
          .post(format!("{}/accounts/{account}/workers/assets/upload/{h}", cf.base))
          .bearer_auth(&jwt)
          .header("Content-Type", mime)
          .body(bytes),
        None => cf
          .http
          .post(format!("{}/accounts/{account}/workers/assets/upload?base64=true", cf.base))
          .bearer_auth(&jwt)
          .multipart(form),
      };
      match Cf::send(rb).await {
        Ok(v) => {
          last = v;
          break;
        }
        Err(e) if attempt < 3 && (e.status == 0 || e.status >= 500 || e.status == 429) => {
          tokio_sleep(Duration::from_secs(2u64 << attempt)).await;
        }
        Err(e) => return Err(e.explain("화면 파일 올리기")),
      }
    }
    if let Some(j) = last.get("jwt").and_then(|j| j.as_str()) {
      completion = j.to_string();
    }
    sent += bucket.len();
    set_progress(|p| p.done = sent);
  }
  if completion.is_empty() {
    return Err("화면 파일을 다 올리지 못했어요. 다시 눌러 주세요.".into());
  }
  Ok(completion)
}

async fn tokio_sleep(d: Duration) {
  tokio::time::sleep(d).await;
}

#[allow(clippy::too_many_arguments)]
async fn deploy(
  app: &AppHandle,
  b: &Bundle,
  dir: &std::path::Path,
  token: String,
  account: &str,
  script: &str,
  create: Option<bool>,
  subdomain: Option<String>,
  password: Option<String>,
) -> Result<Deployed, String> {
  let cf = Cf::new(token)?;
  let target = Target { account, script, create };
  let pushed =
    push(&cf, b, dir, &target, subdomain, password, |origin| secret_get(&update_key_user(origin)).is_some()).await?;
  if let Some(k) = &pushed.update_key {
    secret_set(&update_key_user(&pushed.origin), k)?;
  }
  let origin = pushed.origin;

  let mine = MyServer { account_id: account.to_string(), origin: origin.clone() };
  let s = dock::with(app, |d| {
    d.settings.mine = Some(mine);
    d.to_save()
  });
  settings::save(app, &s);

  // ⑤ 새 주소가 열리는지 확인 (처음 만든 주소는 몇 분 걸릴 수 있음)
  step("check", "주소가 열리는지 확인");
  let url = url::Url::parse(&origin).map_err(|e| e.to_string())?;
  for _ in 0..40 {
    if let Ok(info) = server::check(&url).await {
      if info.version == b.version {
        dock::with(app, |d| d.verified.insert(info.origin.clone()));
        return Ok(Deployed { origin, version: b.version.clone(), waiting: false });
      }
    }
    tokio_sleep(Duration::from_secs(4)).await;
  }
  Ok(Deployed { origin, version: b.version.clone(), waiting: true })
}

/// 어디에 올리는지
struct Target<'a> {
  account: &'a str,
  /// 서버(Worker) 이름
  script: &'a str,
  /// Some(true) 새로 만들기만 · Some(false) 바꾸기만 · None 둘 다
  create: Option<bool>,
}

/// Cloudflare에 올린 결과
#[derive(Debug)]
struct Pushed {
  origin: String,
  /// 새로 넣은 '접속 인원 확인' 열쇠 (이 PC의 암호 보관함에 저장할 것)
  update_key: Option<String>,
}

/// ①~④: 주소 이름 · 화면 파일 · 서버 코드(+비밀값) · 주소 켜기
/// has_key: 이 PC에 그 서버의 접속 확인 열쇠가 이미 있는지
async fn push(
  cf: &Cf,
  b: &Bundle,
  dir: &std::path::Path,
  target: &Target<'_>,
  subdomain: Option<String>,
  password: Option<String>,
  has_key: impl Fn(&str) -> bool,
) -> Result<Pushed, String> {
  let (account, script) = (target.account, target.script);

  // ① workers.dev 주소 이름
  step("subdomain", "주소 확인");
  let sub = match cf.subdomain(account).await.map_err(|e| e.explain("주소 확인"))? {
    Some(s) => s,
    None => {
      let name = subdomain.ok_or("주소 이름을 정해 주세요.")?;
      step("subdomain", "주소 이름 만들기");
      match cf
        .json(reqwest::Method::PUT, &format!("/accounts/{account}/workers/subdomain"), &json!({ "subdomain": name }))
        .await
      {
        Ok(v) => v.get("subdomain").and_then(|s| s.as_str()).unwrap_or(&name).to_string(),
        Err(e) if e.has(10031) => {
          return Err(format!("'{name}'은(는) 이미 다른 사람이 쓰는 주소 이름이에요. 다른 이름으로 정해 주세요."));
        }
        Err(e) => return Err(e.explain("주소 이름 만들기")),
      }
    }
  };
  let origin = format!("https://{script}.{sub}.workers.dev");
  let current = cf.existing(account, script).await.map_err(|e| e.explain("서버 확인"))?;
  let fresh = current.is_none();
  match (target.create, fresh) {
    (Some(true), false) => {
      return Err(format!("이 계정에 '{script}' 이름의 Worker가 이미 있어요. 다른 이름으로 정해 주세요."));
    }
    (Some(false), true) => return Err(format!("이 계정에서 '{script}' 서버를 찾지 못했어요. 목록을 다시 열어 주세요.")),
    _ => {}
  }
  if fresh && password.is_none() {
    return Err("처음 만들 때는 관리자 암호를 정해 주세요.".into());
  }
  // 이미 있는 Worker는 쌤드롭일 때만 바꿈 (다른 프로그램을 덮어쓰지 않게) · 선생님이 넣은 R2 연결은 그대로
  let mut keep_r2 = Vec::new();
  if !fresh {
    let now = cf.bindings(account, script).await.map_err(|e| e.explain("서버 확인"))?;
    if !is_ssamdrop(&now) {
      return Err(format!("'{script}'은(는) 쌤드롭 서버가 아니에요. 다른 이름으로 정해 주세요."));
    }
    keep_r2 = r2_bindings(&now);
  }
  let migrations = migrations_to_send(&b.migrations, current.flatten().as_deref())?;

  // ② 화면 파일
  step("assets", "화면 파일 올리기");
  let assets_jwt = upload_assets(cf, account, script, b, dir).await?;

  // ③ 서버 코드 + 비밀값
  step("script", "서버 올리기");
  let mut bindings: Vec<Value> = b
    .durable_objects
    .iter()
    .map(|d| json!({ "type": "durable_object_namespace", "name": d.name, "class_name": d.class_name }))
    .chain(keep_r2)
    .collect();
  let mut new_update_key = None;
  if fresh {
    let update_key = random_text(48)?;
    bindings
      .push(json!({ "type": "secret_text", "name": "ADMIN_PASSWORD", "text": password.clone().unwrap_or_default() }));
    bindings.push(json!({ "type": "secret_text", "name": "SESSION_SECRET", "text": random_text(48)? }));
    bindings.push(json!({ "type": "secret_text", "name": "UPDATE_KEY", "text": update_key }));
    new_update_key = Some(update_key);
  }
  let mut meta = json!({
    "main_module": b.main_module,
    "compatibility_date": b.compatibility_date,
    "compatibility_flags": b.compatibility_flags,
    "bindings": bindings,
    "assets": {
      "jwt": assets_jwt,
      "config": {
        "not_found_handling": b.assets_config.not_found_handling,
        "run_worker_first": b.assets_config.run_worker_first,
        "_headers": b.assets_config.headers,
        "_redirects": b.assets_config.redirects,
      }
    },
    "observability": { "enabled": true },
  });
  if !fresh {
    // 이미 저장된 비밀값(관리자 암호 등)은 그대로 둠
    meta["keep_bindings"] = json!(["secret_text"]);
  }
  if let Some(m) = migrations {
    meta["migrations"] = m;
  }
  let mut form = reqwest::multipart::Form::new().text("metadata", meta.to_string());
  for m in &b.modules {
    let bytes = read_inside(&dir.join("worker"), &m.name)?;
    let mime = match m.kind.as_str() {
      "esm" => "application/javascript+module",
      "wasm" => "application/wasm",
      _ => "application/octet-stream",
    };
    let part =
      reqwest::multipart::Part::bytes(bytes).file_name(m.name.clone()).mime_str(mime).map_err(|e| e.to_string())?;
    form = form.part(m.name.clone(), part);
  }
  Cf::send(
    cf.req(reqwest::Method::PUT, &format!("/accounts/{account}/workers/scripts/{script}?excludeScript=true"))
      .multipart(form),
  )
  .await
  .map_err(|e| e.explain("서버 올리기"))?;

  // 새 버전으로 바꿀 때: 암호를 바꾸거나, 이 PC에 접속 확인 열쇠가 없으면 새로 넣음
  let secrets = format!("/accounts/{account}/workers/scripts/{script}/secrets");
  if !fresh {
    if let Some(p) = &password {
      step("script", "관리자 암호 바꾸기");
      cf.json(reqwest::Method::PUT, &secrets, &json!({ "name": "ADMIN_PASSWORD", "text": p, "type": "secret_text" }))
        .await
        .map_err(|e| e.explain("관리자 암호 바꾸기"))?;
    }
    if !has_key(&origin) {
      let k = random_text(48)?;
      cf.json(reqwest::Method::PUT, &secrets, &json!({ "name": "UPDATE_KEY", "text": k, "type": "secret_text" }))
        .await
        .map_err(|e| e.explain("서버 열쇠 넣기"))?;
      new_update_key = Some(k);
    }
  }
  // ④ workers.dev 주소 켜기
  step("address", "주소 켜기");
  Cf::send(
    cf.req(reqwest::Method::POST, &format!("/accounts/{account}/workers/scripts/{script}/subdomain"))
      .header("Cloudflare-Workers-Script-Api-Date", "2025-08-01")
      .json(&json!({ "enabled": true, "previews_enabled": false })),
  )
  .await
  .map_err(|e| e.explain("주소 켜기"))?;

  Ok(Pushed { origin, update_key: new_update_key })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn finds_ssamdrop_servers_and_keeps_r2() {
    let lesson = vec![
      json!({ "type": "durable_object_namespace", "name": "REGISTRY", "class_name": "Registry", "namespace_id": "a" }),
      json!({ "type": "durable_object_namespace", "name": "ROOM", "class_name": "Room", "namespace_id": "b" }),
      json!({ "type": "r2_bucket", "name": "FILES", "bucket_name": "ssamdrop-files" }),
      json!({ "type": "secret_text", "name": "ADMIN_PASSWORD" }),
      json!({ "type": "secret_text", "name": "SESSION_SECRET" }),
    ];
    assert!(is_ssamdrop(&lesson));
    assert!(!has_secret(&lesson, "UPDATE_KEY"), "직접 올린 서버");
    assert_eq!(r2_bindings(&lesson), vec![json!({ "type": "r2_bucket", "name": "FILES", "bucket_name": "ssamdrop-files" })]);
    let other = vec![json!({ "type": "durable_object_namespace", "name": "ROOM", "class_name": "Room" })];
    assert!(!is_ssamdrop(&other), "Room만 있는 다른 프로그램은 쌤드롭이 아님");
    assert!(!is_ssamdrop(&[json!({ "type": "kv_namespace", "name": "KV", "namespace_id": "x" })]));
    let mut sidebar = lesson[..2].to_vec();
    sidebar.push(json!({ "type": "secret_text", "name": "UPDATE_KEY" }));
    assert!(has_secret(&sidebar, "UPDATE_KEY") && r2_bindings(&sidebar).is_empty());
  }

  #[test]
  fn suggests_unused_names() {
    let taken = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert_eq!(suggest_name("ssamdrop", &taken(&["classplayer"])), "ssamdrop");
    assert_eq!(suggest_name("ssamdrop", &taken(&["ssamdrop", "isee-app"])), "ssamdrop-2");
    assert_eq!(suggest_name("ssamdrop", &taken(&["ssamdrop", "ssamdrop-2"])), "ssamdrop-3");
  }

  #[test]
  fn subdomain_rules() {
    assert!(valid_subdomain("kimteacher"));
    assert!(valid_subdomain("kim-2026"));
    assert!(!valid_subdomain("-kim"));
    assert!(!valid_subdomain("kim-"));
    assert!(!valid_subdomain("Kim"));
    assert!(!valid_subdomain("김선생"));
    assert!(!valid_subdomain(""));
    assert!(!valid_subdomain(&"a".repeat(64)));
  }

  #[test]
  fn migrations_follow_wrangler_rules() {
    let all = vec![
      json!({ "tag": "v1", "new_sqlite_classes": ["Registry", "Room"] }),
      json!({ "tag": "v2", "new_sqlite_classes": ["FileBlob"] }),
    ];
    let first = migrations_to_send(&all, None).unwrap().unwrap();
    assert_eq!(first["new_tag"], "v2");
    assert!(first.get("old_tag").is_none());
    assert_eq!(first["steps"].as_array().unwrap().len(), 2);
    assert!(first["steps"][0].get("tag").is_none());
    let next = migrations_to_send(&all, Some("v1")).unwrap().unwrap();
    assert_eq!(next["old_tag"], "v1");
    assert_eq!(next["steps"].as_array().unwrap().len(), 1);
    assert_eq!(next["steps"][0]["new_sqlite_classes"][0], "FileBlob");
    assert!(migrations_to_send(&all, Some("v2")).unwrap().is_none());
    assert!(migrations_to_send(&all, Some("v9")).is_err());
  }

  #[test]
  fn random_text_is_long_and_varied() {
    let a = random_text(48).unwrap();
    let b = random_text(48).unwrap();
    assert_eq!(a.len(), 48);
    assert_ne!(a, b);
    assert!(a.bytes().all(|c| c.is_ascii_alphanumeric()));
  }

  /// 가짜 Cloudflare에 실제로 올려 보기 (요청 모양 점검) — 먼저 `node scripts/fake-cloudflare.mjs 8799` (매번 새로 켜기)
  ///   SSAMDROP_CF_API=http://127.0.0.1:8799/client/v4 cargo test -- --ignored push_to_fake_cloudflare
  /// 가짜 계정: 주소 이름 faketeacher · Worker = ssamdrop(직접 올린 서버, R2 FILES) · classplayer · isee-app
  #[test]
  #[ignore]
  fn push_to_fake_cloudflare() {
    let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../server");
    let b: Bundle = serde_json::from_str(&std::fs::read_to_string(dir.join("server.json")).unwrap()).unwrap();
    let cf = Cf::new("fake-token-for-local-test".into()).unwrap();
    assert!(cf.base.starts_with("http://127.0.0.1"), "SSAMDROP_CF_API를 가짜 Cloudflare 주소로");
    let acct = "0123456789abcdef0123456789abcdef";
    let at = |script, create| Target { account: acct, script, create };
    let state = |cf: &Cf| {
      let url = cf.base.replace("/client/v4", "/__state");
      async move { reqwest::get(url).await.unwrap().json::<Value>().await.unwrap() }
    };
    tauri::async_runtime::block_on(async {
      // 목록: 쌤드롭만 (Room·Registry), 직접 올린 서버 · R2 표시, 새 이름 제안
      let list = list_servers(&cf, acct, None, "ssamdrop", |_| false).await.unwrap();
      let names: Vec<_> = list.servers.iter().map(|s| s.name.as_str()).collect();
      assert_eq!(names, ["ssamdrop"]);
      assert!(!list.servers[0].managed && list.servers[0].r2);
      assert_eq!(list.servers[0].origin.as_deref(), Some("https://ssamdrop.faketeacher.workers.dev"));
      assert_eq!(list.suggest, "ssamdrop-2");
      assert_eq!(list.names.len(), 3);

      // 새로 만들기인데 같은 이름이 있으면 멈춤 · 쌤드롭이 아닌 Worker는 바꾸지 않음
      let e = push(&cf, &b, &dir, &at("ssamdrop", Some(true)), None, Some("password-1234".into()), |_| false).await;
      assert!(e.unwrap_err().contains("이미 있어요"));
      let e = push(&cf, &b, &dir, &at("classplayer", Some(false)), None, None, |_| false).await;
      assert!(e.unwrap_err().contains("쌤드롭 서버가 아니에요"));
      let e = push(&cf, &b, &dir, &at("isee-app", None), None, Some("password-1234".into()), |_| false).await;
      assert!(e.unwrap_err().contains("쌤드롭 서버가 아니에요"));

      // 직접 올린 서버를 새 버전으로: R2 연결 · 비밀값 그대로, 접속 확인 열쇠 새로, 이주 v1 → v2
      let up = push(&cf, &b, &dir, &at("ssamdrop", Some(false)), None, None, |_| false).await.unwrap();
      assert_eq!(up.origin, "https://ssamdrop.faketeacher.workers.dev");
      assert!(up.update_key.is_some());
      let st = state(&cf).await;
      let meta = &st["meta"]["ssamdrop"];
      let binds = meta["bindings"].as_array().unwrap();
      assert!(binds.iter().any(|x| x["type"] == "r2_bucket" && x["name"] == "FILES" && x["bucket_name"] == "ssamdrop-files"));
      assert!(!binds.iter().any(|x| x["type"] == "secret_text"), "바꿀 때는 비밀값을 보내지 않음");
      assert_eq!(meta["keep_bindings"], json!(["secret_text"]));
      assert_eq!(meta["migrations"]["old_tag"], "v1");
      let names_now: Vec<_> =
        st["scripts"]["ssamdrop"]["bindings"].as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
      for n in ["ADMIN_PASSWORD", "SESSION_SECRET", "UPDATE_KEY", "FILES", "BLOBS"] {
        assert!(names_now.contains(&n), "{n}이(가) 남아 있어야 함: {names_now:?}");
      }

      // 같은 계정에 하나 더 만들기
      let e = push(&cf, &b, &dir, &at("ssamdrop-2", Some(true)), None, None, |_| false).await;
      assert!(e.is_err(), "처음인데 암호가 없으면 막힘");
      let two = push(&cf, &b, &dir, &at("ssamdrop-2", Some(true)), None, Some("password-1234".into()), |_| false)
        .await
        .unwrap();
      assert_eq!(two.origin, "https://ssamdrop-2.faketeacher.workers.dev");
      assert!(two.update_key.is_some());
      let st = state(&cf).await;
      assert!(!st["meta"]["ssamdrop-2"]["bindings"].as_array().unwrap().iter().any(|x| x["type"] == "r2_bucket"));
      let list = list_servers(&cf, acct, Some(two.origin.clone()), "ssamdrop", |o| o == two.origin).await.unwrap();
      let names: Vec<_> = list.servers.iter().map(|s| s.name.as_str()).collect();
      assert_eq!(names.len(), 2);
      assert!(names.contains(&"ssamdrop") && names.contains(&"ssamdrop-2"));
      let s2 = list.servers.iter().find(|s| s.name == "ssamdrop-2").unwrap();
      assert!(s2.managed && s2.this_pc && s2.current);
      assert!(list.servers.iter().find(|s| s.name == "ssamdrop").unwrap().managed, "바꾼 뒤에는 사이드바가 관리");
      assert_eq!(list.suggest, "ssamdrop-3");
    });
  }

  #[test]
  fn bundle_paths_stay_inside() {
    let dir = std::env::temp_dir();
    assert!(read_inside(&dir, "../etc/passwd").is_err());
    assert!(read_inside(&dir, "/etc/passwd").is_err());
    assert!(read_inside(&dir, "a//b").is_err());
  }
}
