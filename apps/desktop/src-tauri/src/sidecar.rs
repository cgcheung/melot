//! Node Sidecar 子进程托管：
//! - 启动时生成 32 字节密码学安全随机 hex Token（经环境变量注入）；
//! - 解析 stdout 单行 JSON 握手 {"type":"ready","port":<port>} 获取随机端口；
//! - 封装带 Bearer Token 的 loopback HTTP 请求；
//! - App 退出 / Drop 时优雅终止子进程。

use std::ffi::OsStr;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::de::DeserializeOwned;

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("IO 错误：{0}")]
    Io(#[from] std::io::Error),
    #[error("Sidecar 握手失败：{0}")]
    Handshake(String),
    #[error("Sidecar 接口错误（HTTP {status}）：{body}")]
    Api { status: u16, body: String },
    #[error("HTTP 请求失败：{0}")]
    Http(#[from] reqwest::Error),
    #[error("随机数生成失败：{0}")]
    Random(String),
    #[error("{0}")]
    NotFound(String),
}

/// 密码学安全随机 hex 字符串（bytes 字节 → 2*bytes 个 hex 字符）。
pub fn random_hex(bytes: usize) -> Result<String, SidecarError> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| SidecarError::Random(e.to_string()))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// 生成 32 字节（64 hex 字符）一次性 Bearer Token。
pub fn generate_token() -> Result<String, SidecarError> {
    random_hex(32)
}

/// 解析 Sidecar stdout 握手行；非 ready 或非法 JSON 返回 None。
pub fn parse_ready_line(line: &str) -> Option<u16> {
    let value: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    if value.get("type")?.as_str()? != "ready" {
        return None;
    }
    let port = value.get("port")?.as_u64()?;
    u16::try_from(port).ok()
}

/// 开发期默认 Sidecar 产物路径：packages/sidecar/dist/index.js。
pub fn default_script_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../packages/sidecar/dist/index.js")
}

/// 解析 Sidecar 入口路径，优先级：
/// 1. 环境变量 `MELOT_SIDECAR_ENTRY`；
/// 2. Tauri `resource_dir/sidecar/index.js`（正式版 `.app` 主路径）；
/// 3. 当前可执行文件同级推导 `../Resources/sidecar/index.js`（macOS `.app` 兜底）；
/// 4. 开发态仓库相对路径 `packages/sidecar/dist/index.js`。
pub fn resolve_sidecar_entry(resource_dir: Option<&Path>) -> PathBuf {
    let env_override = std::env::var_os("MELOT_SIDECAR_ENTRY").map(PathBuf::from);
    let current_exe = std::env::current_exe().ok();
    resolve_sidecar_entry_with(
        resource_dir,
        env_override.as_deref(),
        current_exe.as_deref(),
        &default_script_path(),
    )
}

/// 可测的入口解析辅助函数（显式注入环境覆盖值、当前 exe 与开发态路径）。
pub fn resolve_sidecar_entry_with(
    resource_dir: Option<&Path>,
    env_override: Option<&Path>,
    current_exe: Option<&Path>,
    dev_path: &Path,
) -> PathBuf {
    if let Some(env_path) = env_override {
        if !env_path.as_os_str().is_empty() {
            return env_path.to_path_buf();
        }
    }
    if let Some(dir) = resource_dir {
        let bundled = dir.join("sidecar").join("index.js");
        if bundled.is_file() {
            return bundled;
        }
    }
    if let Some(exe) = current_exe {
        if let Some(contents_dir) = exe.parent().and_then(|macos_dir| macos_dir.parent()) {
            let bundled = contents_dir
                .join("Resources")
                .join("sidecar")
                .join("index.js");
            if bundled.is_file() {
                return bundled;
            }
        }
    }
    dev_path.to_path_buf()
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

fn find_node_in_path(path_env: &OsStr) -> Option<PathBuf> {
    for dir in std::env::split_paths(path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join("node");
        if is_executable_file(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn parse_node_version(dir_name: &OsStr) -> (u64, u64, u64) {
    let raw = dir_name.to_string_lossy();
    let trimmed = raw.trim_start_matches('v');
    let mut parts = trimmed.split('.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

fn highest_version_entry(parent: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(parent).ok()?;
    let mut names: Vec<_> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.file_name())
        .collect();
    names.sort_by(|a, b| parse_node_version(a).cmp(&parse_node_version(b)));
    names.pop().map(|name| parent.join(name))
}

/// 构造 `$HOME` 下常见 Node 版本管理器候选路径（按优先级排序）。
fn home_node_candidates(home: &Path) -> Vec<PathBuf> {
    let mut candidates = vec![
        home.join(".volta/bin/node"),
        home.join(".asdf/shims/node"),
        home.join(".nodenv/shims/node"),
    ];
    if let Some(nvm_version) = highest_version_entry(&home.join(".nvm/versions/node")) {
        candidates.push(nvm_version.join("bin/node"));
    }
    if let Some(fnm_version) = highest_version_entry(&home.join(".fnm/node-versions")) {
        candidates.push(fnm_version.join("installation/bin/node"));
    }
    candidates
}

/// 依次尝试环境变量覆盖、`PATH` 扫描、给定探测候选路径，返回首个可执行文件。
fn resolve_node_binary_with_probes(
    env_override: Option<&Path>,
    path_env: Option<&OsStr>,
    probe_candidates: &[PathBuf],
) -> Option<PathBuf> {
    if let Some(override_path) = env_override {
        if is_executable_file(override_path) {
            return Some(override_path.to_path_buf());
        }
    }
    if let Some(path_value) = path_env {
        if let Some(found) = find_node_in_path(path_value) {
            return Some(found);
        }
    }
    probe_candidates
        .iter()
        .find(|candidate| is_executable_file(candidate))
        .cloned()
}

/// 极短超时调用用户 login shell 解析 Node 路径（macOS Finder 启动兜底）。
fn resolve_node_from_login_shell() -> Option<PathBuf> {
    let mut child = Command::new("/bin/zsh")
        .args(["-lc", "command -v node"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout.lines().map(str::trim).find(|l| !l.is_empty())?;
    let path = PathBuf::from(line);
    if is_executable_file(&path) {
        Some(path)
    } else {
        None
    }
}

/// macOS Finder/Dock 极简 `PATH` 下解析可用的 Node 可执行文件：
/// 1. 环境变量 `MELOT_NODE_BIN`；
/// 2. 当前 `PATH` 中的 `node`；
/// 3. macOS 常见安装路径（Homebrew / volta / asdf / nodenv / nvm / fnm）；
/// 4. `/bin/zsh -lc 'command -v node'`；
/// 5. 兜底 `"node"`（由调用方把 `NotFound` 映射为清晰中文报错）。
pub fn resolve_node_binary_with(
    env_override: Option<&Path>,
    path_env: Option<&OsStr>,
    home_dir: Option<&Path>,
) -> PathBuf {
    let mut probes = vec![
        PathBuf::from("/opt/homebrew/bin/node"),
        PathBuf::from("/usr/local/bin/node"),
    ];
    if let Some(home) = home_dir {
        probes.extend(home_node_candidates(home));
    }
    if let Some(found) = resolve_node_binary_with_probes(env_override, path_env, &probes) {
        return found;
    }
    if let Some(found) = resolve_node_from_login_shell() {
        return found;
    }
    PathBuf::from("node")
}

pub fn resolve_node_binary() -> PathBuf {
    let env_override = std::env::var_os("MELOT_NODE_BIN").map(PathBuf::from);
    let path_env = std::env::var_os("PATH");
    let home_dir = std::env::var_os("HOME").map(PathBuf::from);
    resolve_node_binary_with(
        env_override.as_deref(),
        path_env.as_deref(),
        home_dir.as_deref(),
    )
}

/// 给子进程补充包含 Node 所在目录的 `PATH`。
fn child_path_with_node_dir(node_path: &Path) -> Option<std::ffi::OsString> {
    let node_dir = node_path.parent()?;
    if node_dir.as_os_str().is_empty() {
        return None;
    }
    let mut dirs = vec![node_dir.to_path_buf()];
    if let Some(existing) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(dirs).ok()
}

/// 可克隆的轻量 HTTP 句柄（避免在 async 上下文中持有进程 Mutex 守卫）。
#[derive(Clone)]
pub struct SidecarHandle {
    client: reqwest::Client,
    base_url: String,
    token: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountCloseResponse {
    #[allow(dead_code)]
    group_id: String,
    closed: u32,
}

impl SidecarHandle {
    fn auth_header(&self) -> String {
        format!("Bearer {}", self.token)
    }

    /// 通知 Sidecar 关闭并释放某账号组全部平台的持久化浏览器上下文。
    /// 返回实际关闭的上下文数量（无活跃上下文时返回 0，幂等）。
    pub async fn close_account_group_context(&self, group_id: &str) -> Result<u32, SidecarError> {
        let response: AccountCloseResponse = self
            .post_json("/accounts/close", &serde_json::json!({ "groupId": group_id }))
            .await?;
        Ok(response.closed)
    }

    async fn parse_response<T: DeserializeOwned>(
        &self,
        response: reqwest::Response,
    ) -> Result<T, SidecarError> {
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(SidecarError::Api {
                status: status.as_u16(),
                body,
            });
        }
        Ok(response.json::<T>().await?)
    }

    #[allow(dead_code)] // 集成测试使用（/health 探测）
    pub async fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T, SidecarError> {
        let response = self
            .client
            .get(format!("{}{}", self.base_url, path))
            .header("Authorization", self.auth_header())
            .send()
            .await?;
        self.parse_response(response).await
    }

    pub async fn post_json<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &serde_json::Value,
    ) -> Result<T, SidecarError> {
        let response = self
            .client
            .post(format!("{}{}", self.base_url, path))
            .header("Authorization", self.auth_header())
            .json(body)
            .send()
            .await?;
        self.parse_response(response).await
    }
}

pub struct Sidecar {
    child: Child,
    #[allow(dead_code)] // 测试断言使用
    port: u16,
    handle: SidecarHandle,
}

impl Sidecar {
    #[allow(dead_code)] // 测试与兼容调用保留
    pub fn spawn(profiles_root: &Path) -> Result<Self, SidecarError> {
        Self::spawn_with(profiles_root, None, None)
    }

    /// 正式版路径：按 `resource_dir` 优先级解析内置 Sidecar 入口。
    pub fn spawn_with_resource_dir(
        profiles_root: &Path,
        resource_dir: Option<&Path>,
    ) -> Result<Self, SidecarError> {
        let script_path = resolve_sidecar_entry(resource_dir);
        Self::spawn_entry(profiles_root, script_path, None)
    }

    /// 启动 Sidecar 子进程并等待 ready 握手（30 秒超时）。
    /// script / node_bin 可覆盖（测试与打包场景）。
    #[allow(dead_code)]
    pub fn spawn_with(
        profiles_root: &Path,
        script: Option<&Path>,
        node_bin: Option<&str>,
    ) -> Result<Self, SidecarError> {
        let script_path = script
            .map(PathBuf::from)
            .unwrap_or_else(|| resolve_sidecar_entry(None));
        Self::spawn_entry(profiles_root, script_path, node_bin)
    }

    fn spawn_entry(
        profiles_root: &Path,
        script_path: PathBuf,
        node_bin: Option<&str>,
    ) -> Result<Self, SidecarError> {
        if !script_path.exists() {
            return Err(SidecarError::NotFound(format!(
                "未找到 Sidecar 产物 {}，请先运行 pnpm --filter @melot/sidecar build",
                script_path.display()
            )));
        }
        let token = generate_token()?;
        let node_path = match node_bin {
            Some(bin) => PathBuf::from(bin),
            None => resolve_node_binary(),
        };
        let entry_dir = script_path
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let mut command = Command::new(&node_path);
        command
            .arg(&script_path)
            .current_dir(&entry_dir)
            .env("SIDECAR_AUTH_TOKEN", &token)
            .env("SIDECAR_PROFILES_ROOT", profiles_root)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(path_value) = child_path_with_node_dir(&node_path) {
            command.env("PATH", path_value);
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(SidecarError::NotFound(
                    "未找到本机 Node.js 运行环境，请确认已安装 Node.js（如 /opt/homebrew/bin/node）。"
                        .to_string(),
                ));
            }
            Err(error) => return Err(SidecarError::Io(error)),
        };

        // 持续排空 stderr，防止管道写满阻塞子进程
        if let Some(stderr) = child.stderr.take() {
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for _ in reader.lines() {}
            });
        }

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| SidecarError::Handshake("无法读取 Sidecar stdout".into()))?;
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => {
                        if tx.send(line).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        let start = Instant::now();
        let timeout = Duration::from_secs(30);
        let port = loop {
            let remaining = timeout.saturating_sub(start.elapsed());
            if remaining.is_zero() {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SidecarError::Handshake("等待 ready 握手超时（30s）".into()));
            }
            match rx.recv_timeout(remaining) {
                Ok(line) => {
                    if let Some(port) = parse_ready_line(&line) {
                        break port;
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SidecarError::Handshake("等待 ready 握手超时（30s）".into()));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SidecarError::Handshake(
                        "Sidecar 进程在握手前提前退出".into(),
                    ));
                }
            }
        };

        let handle = SidecarHandle {
            client: reqwest::Client::new(),
            base_url: format!("http://127.0.0.1:{port}"),
            token,
        };
        Ok(Self {
            child,
            port,
            handle,
        })
    }

    #[allow(dead_code)] // 测试断言使用
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn handle(&self) -> SidecarHandle {
        self.handle.clone()
    }

    /// 优雅终止 Sidecar 子进程（App 退出时调用；Drop 时兜底）。
    pub fn shutdown(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_32_bytes_hex_and_unique() {
        let a = generate_token().unwrap();
        let b = generate_token().unwrap();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn parse_ready_line_accepts_only_valid_handshake() {
        assert_eq!(parse_ready_line(r#"{"type":"ready","port":54321}"#), Some(54321));
        assert_eq!(parse_ready_line("  {\"type\":\"ready\",\"port\":1}  "), Some(1));
        assert_eq!(parse_ready_line(r#"{"type":"error","port":54321}"#), None);
        assert_eq!(parse_ready_line(r#"{"type":"ready"}"#), None);
        assert_eq!(parse_ready_line(r#"{"type":"ready","port":70000}"#), None);
        assert_eq!(parse_ready_line("not json"), None);
        assert_eq!(parse_ready_line(""), None);
    }

    #[test]
    fn default_script_path_points_to_sidecar_dist() {
        let path = default_script_path();
        assert!(path.ends_with("packages/sidecar/dist/index.js"));
    }

    #[test]
    fn missing_script_returns_clear_error() {
        let dir = tempfile::tempdir().unwrap();
        let result = Sidecar::spawn_with(
            dir.path(),
            Some(Path::new("/nonexistent/sidecar/index.js")),
            None,
        );
        assert!(matches!(result, Err(SidecarError::NotFound(_))));
    }

    #[test]
    fn resource_dir_sidecar_entry_takes_priority_over_dev_path() {
        let resource_dir = tempfile::tempdir().unwrap();
        let sidecar_dir = resource_dir.path().join("sidecar");
        std::fs::create_dir_all(&sidecar_dir).unwrap();
        let bundled_entry = sidecar_dir.join("index.js");
        std::fs::write(&bundled_entry, "// bundled").unwrap();

        let resolved = resolve_sidecar_entry_with(
            Some(resource_dir.path()),
            None,
            None,
            Path::new("/repo/packages/sidecar/dist/index.js"),
        );
        assert_eq!(resolved, bundled_entry);
        assert!(!resolved.ends_with("packages/sidecar/dist/index.js"));
    }

    #[test]
    fn env_override_takes_priority_over_resource_dir() {
        let resource_dir = tempfile::tempdir().unwrap();
        let sidecar_dir = resource_dir.path().join("sidecar");
        std::fs::create_dir_all(&sidecar_dir).unwrap();
        std::fs::write(sidecar_dir.join("index.js"), "// bundled").unwrap();
        let override_entry = Path::new("/custom/sidecar/index.js");

        let resolved = resolve_sidecar_entry_with(
            Some(resource_dir.path()),
            Some(override_entry),
            None,
            Path::new("/repo/packages/sidecar/dist/index.js"),
        );
        assert_eq!(resolved, override_entry);
    }

    #[cfg(unix)]
    fn write_executable_stub(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(path, "#!/bin/sh\nexit 0\n").unwrap();
        let mut perms = std::fs::metadata(path).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(path, perms).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn resolve_node_binary_with_minimal_finder_path() {
        let home = tempfile::tempdir().unwrap();
        let stub = home.path().join(".volta/bin/node");
        write_executable_stub(&stub);

        let resolved = resolve_node_binary_with(
            None,
            Some(OsStr::new("/usr/bin:/bin")),
            Some(home.path()),
        );

        let system_candidates = [
            PathBuf::from("/opt/homebrew/bin/node"),
            PathBuf::from("/usr/local/bin/node"),
        ];
        if let Some(system_node) = system_candidates.iter().find(|p| is_executable_file(p)) {
            assert_eq!(&resolved, system_node);
        } else {
            assert_eq!(resolved, stub);
        }

        // 自定义探测列表中，临时测试桩必须被命中（不依赖宿主是否已装 Node）。
        let via_probe = resolve_node_binary_with_probes(
            None,
            Some(OsStr::new("/usr/bin:/bin")),
            &[stub.clone()],
        );
        assert_eq!(via_probe, Some(stub));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_node_binary_honors_env_override() {
        let dir = tempfile::tempdir().unwrap();
        let override_node = dir.path().join("custom-node");
        write_executable_stub(&override_node);

        let resolved = resolve_node_binary_with(
            Some(&override_node),
            Some(OsStr::new("/usr/bin:/bin")),
            None,
        );
        assert_eq!(resolved, override_node);
    }

    /// 集成测试：真实拉起构建产物 Sidecar，验证握手、鉴权与优雅退出。
    /// 产物不存在时跳过（需先 pnpm --filter @melot/sidecar build）。
    #[tokio::test]
    async fn spawn_real_sidecar_health_and_auth() {
        let script = default_script_path();
        if !script.exists() {
            eprintln!("跳过：Sidecar 产物尚未构建（{}）", script.display());
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let mut sidecar = Sidecar::spawn(dir.path()).expect("spawn sidecar");
        assert!(sidecar.port() > 0);

        #[derive(serde::Deserialize)]
        struct Health {
            status: String,
        }
        let health: Health = sidecar.handle().get_json("/health").await.unwrap();
        assert_eq!(health.status, "ok");

        // 释放不存在的账号组上下文应幂等返回 0，打通删除账号组前的 Sidecar 通知链路
        let closed = sidecar
            .handle()
            .close_account_group_context("group-a")
            .await
            .unwrap();
        assert_eq!(closed, 0);

        // 错误 Token 必须 401
        let client = reqwest::Client::new();
        let response = client
            .get(format!("http://127.0.0.1:{}/health", sidecar.port()))
            .header("Authorization", "Bearer wrong-token")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), 401);

        sidecar.shutdown();
    }
}