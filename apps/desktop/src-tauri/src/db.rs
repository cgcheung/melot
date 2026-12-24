//! 本地 SQLite 数据层：account_groups / drafts / dispatch_runs 三张表与迁移初始化。
//! 账号组创建时自动生成安全隔离的 profile_dir（禁止目录穿越）。

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::sidecar::random_hex;

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("数据库错误：{0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("JSON 序列化错误：{0}")]
    Json(#[from] serde_json::Error),
    #[error("路径安全校验失败：{0}")]
    PathSafety(String),
    #[error("输入非法：{0}")]
    InvalidInput(String),
    #[error("记录不存在：{0}")]
    NotFound(String),
    #[error("随机数生成失败：{0}")]
    Random(String),
    #[error("清理账号组数据目录失败：{0}")]
    ProfileCleanup(String),
}

pub type Result<T> = std::result::Result<T, DbError>;

/* ---------------------------------- 数据模型 ---------------------------------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountGroup {
    pub id: String,
    pub name: String,
    pub enabled_platforms: Vec<String>,
    pub profile_dir: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateAccountGroupInput {
    pub name: String,
    pub enabled_platforms: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountGroupInput {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub enabled_platforms: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publish_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub music_query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_declaration: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: String,
    pub group_id: String,
    pub content_type: String,
    pub media_files: Vec<String>,
    pub cover_path: Option<String>,
    pub common_title: String,
    pub common_body: String,
    pub common_tags: Vec<String>,
    pub platform_overrides: HashMap<String, PlatformOverride>,
    #[serde(default = "default_publish_mode")]
    pub publish_mode: String,
    #[serde(default)]
    pub scheduled_at: Option<String>,
    #[serde(default = "default_music_mode")]
    pub music_mode: String,
    #[serde(default)]
    pub music_query: Option<String>,
    #[serde(default)]
    pub original_declaration: bool,
    pub created_at: String,
    pub updated_at: String,
}

fn default_publish_mode() -> String {
    "immediate".to_string()
}

fn default_music_mode() -> String {
    "auto_instrumental".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDraftInput {
    #[serde(default)]
    pub id: Option<String>,
    pub group_id: String,
    pub content_type: String,
    pub media_files: Vec<String>,
    #[serde(default)]
    pub cover_path: Option<String>,
    #[serde(default)]
    pub common_title: String,
    #[serde(default)]
    pub common_body: String,
    #[serde(default)]
    pub common_tags: Vec<String>,
    #[serde(default)]
    pub platform_overrides: HashMap<String, PlatformOverride>,
    #[serde(default = "default_publish_mode")]
    pub publish_mode: String,
    #[serde(default)]
    pub scheduled_at: Option<String>,
    #[serde(default = "default_music_mode")]
    pub music_mode: String,
    #[serde(default)]
    pub music_query: Option<String>,
    #[serde(default)]
    pub original_declaration: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchRun {
    pub id: String,
    pub draft_id: String,
    pub group_id: String,
    pub platform: String,
    pub status: String,
    pub message: String,
    pub created_at: String,
    pub updated_at: String,
}

/// 与 shared `ResolvedPlatformContent` 对齐的合并结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedContent {
    pub content_type: String,
    pub media_files: Vec<String>,
    pub cover_path: Option<String>,
    pub title: String,
    pub body: String,
    pub tags: Vec<String>,
    pub publish_mode: String,
    pub scheduled_at: Option<String>,
    #[serde(default = "default_music_mode")]
    pub music_mode: String,
    #[serde(default)]
    pub music_query: Option<String>,
    #[serde(default)]
    pub original_declaration: bool,
}

/* ---------------------------------- 校验工具 ---------------------------------- */

pub fn is_valid_platform(platform: &str) -> bool {
    matches!(platform, "xiaohongshu" | "douyin")
}

/// 各平台单条内容允许的最大话题标签数量（与 shared `PLATFORM_TAG_LIMITS` 对齐）。
pub fn platform_tag_limit(platform: &str) -> usize {
    match platform {
        "xiaohongshu" => 10,
        "douyin" => 5,
        _ => 10,
    }
}

/// 清洗标签（去空白、去前导 `#`）、按序去重并按平台上限截断。
fn normalize_and_limit_tags(platform: &str, raw_tags: &[String]) -> Vec<String> {
    let limit = platform_tag_limit(platform);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in raw_tags {
        let cleaned = raw.trim().trim_start_matches('#').trim();
        if cleaned.is_empty() {
            continue;
        }
        if seen.insert(cleaned.to_string()) {
            out.push(cleaned.to_string());
            if out.len() >= limit {
                break;
            }
        }
    }
    out
}

pub fn is_valid_content_type(content_type: &str) -> bool {
    matches!(content_type, "image_text" | "video")
}

pub fn is_valid_publish_mode(mode: &str) -> bool {
    matches!(mode, "immediate" | "scheduled")
}

pub fn is_valid_music_mode(mode: &str) -> bool {
    matches!(mode, "none" | "auto_instrumental" | "custom")
}

/// 定时时间最小提前量（5 分钟）与最大跨度（14 天），与 shared 保持一致。
const SCHEDULE_MIN_LEAD_MINUTES: i64 = 5;
const SCHEDULE_MAX_HORIZON_DAYS: i64 = 14;

/// 校验定时时间：格式合法、至少晚于 now + 5min、不超过 now + 14 天。
/// 支持 RFC3339（带偏移 / Z）与本地 `YYYY-MM-DDTHH:mm[:ss]`（按本机时区解释）。
/// 返回解析出的 UTC 时间；非法返回中文错误。now 可注入以便确定性单测。
pub fn validate_schedule_time(
    scheduled_at: &str,
    now: chrono::DateTime<Utc>,
) -> Result<chrono::DateTime<Utc>> {
    use chrono::{Duration, Local, NaiveDateTime, TimeZone};
    let trimmed = scheduled_at.trim();
    if trimmed.is_empty() {
        return Err(DbError::InvalidInput(
            "定时时间不能为空，请选择一个未来的发布日期时间。".into(),
        ));
    }
    let dt = if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        parsed.with_timezone(&Utc)
    } else {
        let naive = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M")
            .or_else(|_| NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M:%S"))
            .map_err(|_| {
                DbError::InvalidInput(format!(
                    "定时时间格式非法「{scheduled_at}」：请使用 ISO 8601（如 2026-12-23T19:30:00+08:00）或 YYYY-MM-DDTHH:mm。"
                ))
            })?;
        Local
            .from_local_datetime(&naive)
            .single()
            .ok_or_else(|| {
                DbError::InvalidInput(format!("定时时间「{scheduled_at}」无法按本机时区解析为合法时间。"))
            })?
            .with_timezone(&Utc)
    };
    let earliest = now + Duration::minutes(SCHEDULE_MIN_LEAD_MINUTES);
    let latest = now + Duration::days(SCHEDULE_MAX_HORIZON_DAYS);
    if dt < earliest {
        return Err(DbError::InvalidInput(
            "定时时间必须至少晚于当前时间 5 分钟，请选择一个更靠后的未来时间。".into(),
        ));
    }
    if dt > latest {
        return Err(DbError::InvalidInput(
            "定时时间不能超过 14 天，请选择 14 天以内的未来时间。".into(),
        ));
    }
    Ok(dt)
}

pub fn is_valid_dispatch_status(status: &str) -> bool {
    matches!(
        status,
        "pending"
            | "launching"
            | "needs_login"
            | "needs_captcha"
            | "filling"
            | "ready_for_manual_publish"
            | "manual_ready"
            | "failed"
    )
}

/// 与 shared `isSafeGroupId` 对齐的 Windows 保留设备名（禁止用作目录名）。
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// 账号组 ID 只允许字母/数字/下划线/连字符，禁止 `.` 与路径分隔符（防目录穿越）。
pub fn sanitize_group_id(id: &str) -> Result<&str> {
    if id.is_empty() || id.len() > 64 {
        return Err(DbError::PathSafety(format!(
            "账号组 ID 长度必须在 1-64 之间：{id:?}"
        )));
    }
    if id.contains('.') {
        return Err(DbError::PathSafety(format!(
            "账号组 ID 禁止包含「.」或「..」：{id:?}"
        )));
    }
    if !id.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') {
        return Err(DbError::PathSafety(format!(
            "账号组 ID 仅允许字母、数字、下划线与连字符，禁止路径分隔符与「..」：{id:?}"
        )));
    }
    if WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| id.eq_ignore_ascii_case(reserved))
    {
        return Err(DbError::PathSafety(format!(
            "账号组 ID 不能使用系统保留名称：{id:?}"
        )));
    }
    Ok(id)
}

/// 规范化绝对路径：消除 `.` / `..`；相对路径或逃逸根目录一律拒绝。
fn normalize_absolute(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err(DbError::PathSafety(format!(
            "路径必须为绝对路径：{}",
            path.display()
        )));
    }
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::ParentDir => {
                if !out.pop() {
                    return Err(DbError::PathSafety(format!(
                        "路径穿越超出根目录：{}",
                        path.display()
                    )));
                }
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    Ok(out)
}

/// 校验 Profile 目录必须严格为 profilesRoot 的直接子目录
/// （防目录穿越 / 绝对路径注入 / 误删根目录或嵌套目录）。
pub fn validate_profile_path(root: &Path, candidate: &Path) -> Result<PathBuf> {
    let normalized_root = normalize_absolute(root)?;
    let normalized_candidate = normalize_absolute(candidate)?;
    if !normalized_candidate.starts_with(&normalized_root) {
        return Err(DbError::PathSafety(format!(
            "Profile 路径 {} 不在根目录 {} 之下，已拒绝",
            candidate.display(),
            root.display()
        )));
    }
    if normalized_candidate == normalized_root {
        return Err(DbError::PathSafety(format!(
            "Profile 路径不能指向根目录本身 {}，已拒绝",
            root.display()
        )));
    }
    if normalized_candidate.parent() != Some(normalized_root.as_path()) {
        return Err(DbError::PathSafety(format!(
            "Profile 路径 {} 必须是根目录 {} 的直接子目录，已拒绝",
            candidate.display(),
            root.display()
        )));
    }
    Ok(normalized_candidate)
}

/// 校验账号组存储的 profile_dir 必须与 `profiles_root/<group_id>` 精确一致，
/// 且严格为 profiles_root 的直接子目录。
pub fn validate_group_profile_dir(
    profiles_root: &Path,
    group_id: &str,
    profile_dir: &Path,
) -> Result<PathBuf> {
    let safe_id = sanitize_group_id(group_id)?;
    let normalized_root = normalize_absolute(profiles_root)?;
    let validated = validate_profile_path(&normalized_root, profile_dir)?;
    let expected = validate_profile_path(&normalized_root, &normalized_root.join(safe_id))?;
    if validated != expected {
        return Err(DbError::PathSafety(format!(
            "账号组 Profile 路径 {} 与账号组 ID「{}」不匹配（期望 {}），已拒绝删除",
            profile_dir.display(),
            group_id,
            expected.display()
        )));
    }
    Ok(validated)
}

/// 安全删除账号组 Profile 目录（含嵌套的 Chrome/Playwright 持久化上下文与锁文件）：
/// - 严格校验路径归属（profiles_root 直接子目录且目录名等于 group_id）；
/// - 拒绝删除符号链接 / 非目录 / 经符号链接越界的路径；
/// - 目录已不存在时幂等成功；
/// - 其他磁盘删除失败返回明确错误。
pub fn remove_group_profile_dir(
    profiles_root: &Path,
    group_id: &str,
    profile_dir: &Path,
) -> Result<()> {
    let target = validate_group_profile_dir(profiles_root, group_id, profile_dir)?;
    let metadata = match std::fs::symlink_metadata(&target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(DbError::ProfileCleanup(format!(
                "读取账号组数据目录 {} 失败：{error}",
                target.display()
            )))
        }
    };
    if metadata.file_type().is_symlink() {
        return Err(DbError::PathSafety(format!(
            "账号组数据目录 {} 是符号链接，出于安全考虑已拒绝删除",
            target.display()
        )));
    }
    if !metadata.is_dir() {
        return Err(DbError::ProfileCleanup(format!(
            "账号组数据路径 {} 不是目录，已拒绝删除",
            target.display()
        )));
    }
    // 追加规范路径归属校验，杜绝父目录符号链接或拼接导致的越界删除。
    let canonical_root = std::fs::canonicalize(profiles_root).map_err(|error| {
        DbError::ProfileCleanup(format!(
            "解析 Profile 根目录 {} 失败：{error}",
            profiles_root.display()
        ))
    })?;
    let canonical_target = std::fs::canonicalize(&target).map_err(|error| {
        DbError::ProfileCleanup(format!(
            "解析账号组数据目录 {} 失败：{error}",
            target.display()
        ))
    })?;
    if canonical_target == canonical_root
        || canonical_target.parent() != Some(canonical_root.as_path())
    {
        return Err(DbError::PathSafety(format!(
            "账号组数据目录 {} 规范化后不在根目录 {} 的直接子目录下，已拒绝删除",
            target.display(),
            profiles_root.display()
        )));
    }
    match std::fs::remove_dir_all(&target) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(DbError::ProfileCleanup(format!(
            "删除账号组数据目录 {} 失败：{error}",
            target.display()
        ))),
    }
}

fn timestamp() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn new_id() -> Result<String> {
    random_hex(8).map_err(|e| DbError::Random(e.to_string()))
}

/// 平台非空字段优先覆写，未填项回退通用文案（与 shared resolvePlatformContent 一致）。
/// publishMode 平台覆盖优先；immediate 模式下 scheduledAt 恒为 None。
pub fn resolve_platform_content(draft: &Draft, platform: &str) -> ResolvedContent {
    fn prefer(override_value: Option<&String>, common: &str) -> String {
        match override_value {
            Some(value) if !value.trim().is_empty() => value.clone(),
            _ => common.to_string(),
        }
    }
    fn prefer_nullable(override_value: Option<&String>, common: Option<&String>) -> Option<String> {
        match override_value {
            Some(value) if !value.trim().is_empty() => Some(value.clone()),
            _ => match common {
                Some(value) if !value.trim().is_empty() => Some(value.clone()),
                _ => None,
            },
        }
    }
    let override_entry = draft.platform_overrides.get(platform);
    let override_tags = override_entry
        .and_then(|o| o.tags.as_ref())
        .map(|tags| normalize_and_limit_tags(platform, tags))
        .filter(|tags| !tags.is_empty());
    let tags = override_tags
        .unwrap_or_else(|| normalize_and_limit_tags(platform, &draft.common_tags));
    let cover = prefer(
        override_entry.and_then(|o| o.cover_path.as_ref()),
        draft.cover_path.as_deref().unwrap_or(""),
    );
    let publish_mode = override_entry
        .and_then(|o| o.publish_mode.clone())
        .filter(|m| is_valid_publish_mode(m))
        .unwrap_or_else(|| {
            if is_valid_publish_mode(&draft.publish_mode) {
                draft.publish_mode.clone()
            } else {
                "immediate".to_string()
            }
        });
    let scheduled_at = if publish_mode == "scheduled" {
        prefer_nullable(
            override_entry.and_then(|o| o.scheduled_at.as_ref()),
            draft.scheduled_at.as_ref(),
        )
    } else {
        None
    };
    let music_mode = override_entry
        .and_then(|o| o.music_mode.clone())
        .filter(|m| is_valid_music_mode(m))
        .unwrap_or_else(|| {
            if is_valid_music_mode(&draft.music_mode) {
                draft.music_mode.clone()
            } else {
                "auto_instrumental".to_string()
            }
        });
    let music_query = if music_mode == "custom" {
        prefer_nullable(
            override_entry.and_then(|o| o.music_query.as_ref()),
            draft.music_query.as_ref(),
        )
    } else {
        None
    };
    let original_declaration = override_entry
        .and_then(|o| o.original_declaration)
        .unwrap_or(draft.original_declaration);
    ResolvedContent {
        content_type: draft.content_type.clone(),
        media_files: draft.media_files.clone(),
        cover_path: if cover.is_empty() { None } else { Some(cover) },
        title: prefer(override_entry.and_then(|o| o.title.as_ref()), &draft.common_title),
        body: prefer(override_entry.and_then(|o| o.body.as_ref()), &draft.common_body),
        tags,
        publish_mode,
        scheduled_at,
        music_mode,
        music_query,
        original_declaration,
    }
}

/* ---------------------------------- 数据库 ---------------------------------- */

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS account_groups (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    enabled_platforms TEXT NOT NULL,
    profile_dir       TEXT NOT NULL,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
    id                 TEXT PRIMARY KEY,
    group_id           TEXT NOT NULL REFERENCES account_groups(id) ON DELETE CASCADE,
    content_type       TEXT NOT NULL CHECK (content_type IN ('image_text', 'video')),
    media_files        TEXT NOT NULL,
    cover_path         TEXT,
    common_title       TEXT NOT NULL DEFAULT '',
    common_body        TEXT NOT NULL DEFAULT '',
    common_tags        TEXT NOT NULL DEFAULT '[]',
    platform_overrides TEXT NOT NULL DEFAULT '{}',
    publish_mode       TEXT NOT NULL DEFAULT 'immediate',
    scheduled_at       TEXT,
    music_mode         TEXT NOT NULL DEFAULT 'auto_instrumental',
    music_query        TEXT,
    original_declaration INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_runs (
    id         TEXT PRIMARY KEY,
    draft_id   TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
    group_id   TEXT NOT NULL REFERENCES account_groups(id) ON DELETE CASCADE,
    platform   TEXT NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin')),
    status     TEXT NOT NULL CHECK (status IN (
        'pending', 'launching', 'needs_login', 'needs_captcha',
        'filling', 'ready_for_manual_publish', 'manual_ready', 'failed'
    )),
    message    TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drafts_group ON drafts(group_id);
CREATE INDEX IF NOT EXISTS idx_runs_group ON dispatch_runs(group_id);
CREATE INDEX IF NOT EXISTS idx_runs_draft ON dispatch_runs(draft_id);

PRAGMA user_version = 5;
"#;

pub struct Db {
    conn: Connection,
}

/// 检查表中是否已存在某列（PRAGMA table_info 第 1 列为列名）。
fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let names = stmt.query_map([], |row| row.get::<_, String>(1))?;
    for name in names {
        if name? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// 平滑迁移：按需为旧库补充 V1.1 新增列（不破坏已创建的本地库与既有数据）。
fn migrate(conn: &Connection) -> Result<()> {
    if !column_exists(conn, "drafts", "publish_mode")? {
        conn.execute_batch(
            "ALTER TABLE drafts ADD COLUMN publish_mode TEXT NOT NULL DEFAULT 'immediate';",
        )?;
    }
    if !column_exists(conn, "drafts", "scheduled_at")? {
        conn.execute_batch("ALTER TABLE drafts ADD COLUMN scheduled_at TEXT;")?;
    }
    if !column_exists(conn, "drafts", "music_mode")? {
        conn.execute_batch(
            "ALTER TABLE drafts ADD COLUMN music_mode TEXT NOT NULL DEFAULT 'auto_instrumental';",
        )?;
    }
    if !column_exists(conn, "drafts", "music_query")? {
        conn.execute_batch("ALTER TABLE drafts ADD COLUMN music_query TEXT;")?;
    }
    if !column_exists(conn, "drafts", "original_declaration")? {
        conn.execute_batch(
            "ALTER TABLE drafts ADD COLUMN original_declaration INTEGER NOT NULL DEFAULT 0;",
        )?;
    }
    migrate_dispatch_statuses(conn)?;
    Ok(())
}

/// 旧库 dispatch_runs 的 CHECK 约束不含 `manual_ready`：重建表并原样迁移既有记录。
fn migrate_dispatch_statuses(conn: &Connection) -> Result<()> {
    let table_sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'dispatch_runs'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let Some(table_sql) = table_sql else {
        return Ok(());
    };
    if table_sql.contains("manual_ready") {
        return Ok(());
    }
    conn.execute_batch(
        r#"
        BEGIN IMMEDIATE;
        ALTER TABLE dispatch_runs RENAME TO dispatch_runs_legacy;
        CREATE TABLE dispatch_runs (
            id         TEXT PRIMARY KEY,
            draft_id   TEXT NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
            group_id   TEXT NOT NULL REFERENCES account_groups(id) ON DELETE CASCADE,
            platform   TEXT NOT NULL CHECK (platform IN ('xiaohongshu', 'douyin')),
            status     TEXT NOT NULL CHECK (status IN (
                'pending', 'launching', 'needs_login', 'needs_captcha',
                'filling', 'ready_for_manual_publish', 'manual_ready', 'failed'
            )),
            message    TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        INSERT INTO dispatch_runs (id, draft_id, group_id, platform, status, message, created_at, updated_at)
            SELECT id, draft_id, group_id, platform, status, message, created_at, updated_at
            FROM dispatch_runs_legacy;
        DROP TABLE dispatch_runs_legacy;
        CREATE INDEX IF NOT EXISTS idx_runs_group ON dispatch_runs(group_id);
        CREATE INDEX IF NOT EXISTS idx_runs_draft ON dispatch_runs(draft_id);
        COMMIT;
        "#,
    )?;
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    #[allow(dead_code)] // 单元测试使用；后续里程碑亦可用于内存态预览
    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn)?;
        Ok(Self { conn })
    }

    /* ------------------------------ 账号组 CRUD ------------------------------ */

    pub fn create_account_group(
        &self,
        input: &CreateAccountGroupInput,
        profiles_root: &Path,
    ) -> Result<AccountGroup> {
        let name = input.name.trim();
        if name.is_empty() || name.chars().count() > 128 {
            return Err(DbError::InvalidInput("账号组名称不能为空且不超过 128 字符".into()));
        }
        if input.enabled_platforms.is_empty()
            || !input.enabled_platforms.iter().all(|p| is_valid_platform(p))
        {
            return Err(DbError::InvalidInput(
                "enabledPlatforms 必须至少包含一个合法平台（xiaohongshu/douyin）".into(),
            ));
        }
        let id = new_id()?;
        // 自动分配安全隔离的 profile_dir：profilesRoot/<随机安全ID>
        let profile_dir = validate_profile_path(profiles_root, &profiles_root.join(&id))?;
        let now = timestamp();
        self.conn.execute(
            "INSERT INTO account_groups (id, name, enabled_platforms, profile_dir, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                name,
                serde_json::to_string(&input.enabled_platforms)?,
                profile_dir.to_string_lossy(),
                now,
                now
            ],
        )?;
        self.get_account_group(&id)
    }

    pub fn get_account_group(&self, id: &str) -> Result<AccountGroup> {
        self.conn
            .query_row(
                "SELECT id, name, enabled_platforms, profile_dir, created_at, updated_at
                 FROM account_groups WHERE id = ?1",
                params![id],
                row_to_group,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(format!("账号组 {id}")))
    }

    pub fn list_account_groups(&self) -> Result<Vec<AccountGroup>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, enabled_platforms, profile_dir, created_at, updated_at
             FROM account_groups ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], row_to_group)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(DbError::from)
    }

    pub fn update_account_group(
        &self,
        id: &str,
        input: &UpdateAccountGroupInput,
    ) -> Result<AccountGroup> {
        sanitize_group_id(id)?;
        let mut group = self.get_account_group(id)?;
        if let Some(name) = &input.name {
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.chars().count() > 128 {
                return Err(DbError::InvalidInput("账号组名称不能为空且不超过 128 字符".into()));
            }
            group.name = trimmed.to_string();
        }
        if let Some(platforms) = &input.enabled_platforms {
            if platforms.is_empty() || !platforms.iter().all(|p| is_valid_platform(p)) {
                return Err(DbError::InvalidInput(
                    "enabledPlatforms 必须至少包含一个合法平台".into(),
                ));
            }
            group.enabled_platforms = platforms.clone();
        }
        let now = timestamp();
        let updated = self.conn.execute(
            "UPDATE account_groups SET name = ?1, enabled_platforms = ?2, updated_at = ?3 WHERE id = ?4",
            params![
                group.name,
                serde_json::to_string(&group.enabled_platforms)?,
                now,
                id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(format!("账号组 {id}")));
        }
        self.get_account_group(id)
    }

    /// 删除账号组记录并彻底清理其本地数据目录：
    /// 1. 校验 group_id 与 DB 中 profile_dir 必须严格对应 `profiles_root/<id>`；
    /// 2. 删除 `profiles_root/<id>`（含全部平台浏览器 Profile 与嵌套文件）；
    /// 3. 删除 DB 记录（草稿/分发记录通过外键级联清理）。
    /// 磁盘清理失败时保留 DB 记录并返回明确错误，便于用户排查后重试。
    pub fn delete_account_group(&self, id: &str, profiles_root: &Path) -> Result<()> {
        sanitize_group_id(id)?;
        let group = self.get_account_group(id)?;
        let profile_dir = Path::new(&group.profile_dir);
        validate_group_profile_dir(profiles_root, id, profile_dir)?;

        remove_group_profile_dir(profiles_root, id, profile_dir)?;

        let deleted = self
            .conn
            .execute("DELETE FROM account_groups WHERE id = ?1", params![id])?;
        if deleted == 0 {
            return Err(DbError::NotFound(format!("账号组 {id}")));
        }
        Ok(())
    }

    /* ------------------------------ 草稿 CRUD ------------------------------ */

    pub fn save_draft(&self, input: &SaveDraftInput) -> Result<Draft> {
        if !is_valid_content_type(&input.content_type) {
            return Err(DbError::InvalidInput("contentType 必须为 image_text 或 video".into()));
        }
        if input.media_files.is_empty() || input.media_files.iter().any(|f| f.trim().is_empty()) {
            return Err(DbError::InvalidInput("mediaFiles 不能为空且路径不能为空串".into()));
        }
        if !is_valid_publish_mode(&input.publish_mode) {
            return Err(DbError::InvalidInput("publishMode 必须为 immediate 或 scheduled".into()));
        }
        if !is_valid_music_mode(&input.music_mode) {
            return Err(DbError::InvalidInput(
                "musicMode 必须为 none、auto_instrumental 或 custom".into(),
            ));
        }
        // 外键校验：账号组必须存在
        self.get_account_group(&input.group_id)?;
        for platform in input.platform_overrides.keys() {
            if !is_valid_platform(platform) {
                return Err(DbError::InvalidInput(format!("非法平台覆盖键：{platform}")));
            }
        }
        // 定时时间合法性校验（通用 + 按平台覆盖，仅在生效模式为 scheduled 时校验）
        let now_utc = Utc::now();
        if input.publish_mode == "scheduled" {
            if let Some(scheduled_at) = input.scheduled_at.as_ref().filter(|s| !s.trim().is_empty()) {
                validate_schedule_time(scheduled_at, now_utc)?;
            }
        }
        for override_entry in input.platform_overrides.values() {
            if let Some(mode) = &override_entry.publish_mode {
                if !is_valid_publish_mode(mode) {
                    return Err(DbError::InvalidInput("平台覆盖 publishMode 必须为 immediate 或 scheduled".into()));
                }
            }
            if let Some(music_mode) = &override_entry.music_mode {
                if !is_valid_music_mode(music_mode) {
                    return Err(DbError::InvalidInput(
                        "平台覆盖 musicMode 必须为 none、auto_instrumental 或 custom".into(),
                    ));
                }
            }
            let effective_scheduled = match override_entry.publish_mode.as_deref() {
                Some("scheduled") => true,
                Some("immediate") => false,
                _ => input.publish_mode == "scheduled",
            };
            if effective_scheduled {
                if let Some(scheduled_at) = override_entry.scheduled_at.as_ref().filter(|s| !s.trim().is_empty()) {
                    validate_schedule_time(scheduled_at, now_utc)?;
                }
            }
        }
        let now = timestamp();
        let id = match &input.id {
            Some(id) => {
                let updated = self.conn.execute(
                    "UPDATE drafts SET group_id = ?1, content_type = ?2, media_files = ?3,
                        cover_path = ?4, common_title = ?5, common_body = ?6, common_tags = ?7,
                        platform_overrides = ?8, publish_mode = ?9, scheduled_at = ?10,
                        music_mode = ?11, music_query = ?12, original_declaration = ?13,
                        updated_at = ?14
                     WHERE id = ?15",
                    params![
                        input.group_id,
                        input.content_type,
                        serde_json::to_string(&input.media_files)?,
                        input.cover_path,
                        input.common_title,
                        input.common_body,
                        serde_json::to_string(&input.common_tags)?,
                        serde_json::to_string(&input.platform_overrides)?,
                        input.publish_mode,
                        input.scheduled_at,
                        input.music_mode,
                        input.music_query,
                        input.original_declaration,
                        now,
                        id
                    ],
                )?;
                if updated == 0 {
                    return Err(DbError::NotFound(format!("草稿 {id}")));
                }
                id.clone()
            }
            None => {
                let id = new_id()?;
                self.conn.execute(
                    "INSERT INTO drafts (id, group_id, content_type, media_files, cover_path,
                        common_title, common_body, common_tags, platform_overrides, publish_mode,
                        scheduled_at, music_mode, music_query, original_declaration, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
                    params![
                        id,
                        input.group_id,
                        input.content_type,
                        serde_json::to_string(&input.media_files)?,
                        input.cover_path,
                        input.common_title,
                        input.common_body,
                        serde_json::to_string(&input.common_tags)?,
                        serde_json::to_string(&input.platform_overrides)?,
                        input.publish_mode,
                        input.scheduled_at,
                        input.music_mode,
                        input.music_query,
                        input.original_declaration,
                        now,
                        now
                    ],
                )?;
                id
            }
        };
        self.get_draft(&id)
    }

    pub fn get_draft(&self, id: &str) -> Result<Draft> {
        self.conn
            .query_row(
                "SELECT id, group_id, content_type, media_files, cover_path, common_title,
                    common_body, common_tags, platform_overrides, created_at, updated_at,
                    publish_mode, scheduled_at, music_mode, music_query, original_declaration
                 FROM drafts WHERE id = ?1",
                params![id],
                row_to_draft,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(format!("草稿 {id}")))
    }

    pub fn list_drafts(&self, group_id: Option<&str>) -> Result<Vec<Draft>> {
        let sql = "SELECT id, group_id, content_type, media_files, cover_path, common_title,
                    common_body, common_tags, platform_overrides, created_at, updated_at,
                    publish_mode, scheduled_at, music_mode, music_query, original_declaration
                 FROM drafts";
        let mut drafts = match group_id {
            Some(group_id) => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("{sql} WHERE group_id = ?1 ORDER BY updated_at DESC"))?;
                let rows = stmt.query_map(params![group_id], row_to_draft)?;
                rows.collect::<std::result::Result<Vec<_>, _>>()?
            }
            None => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("{sql} ORDER BY updated_at DESC"))?;
                let rows = stmt.query_map([], row_to_draft)?;
                rows.collect::<std::result::Result<Vec<_>, _>>()?
            }
        };
        drafts.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(drafts)
    }

    pub fn delete_draft(&self, id: &str) -> Result<()> {
        let deleted = self
            .conn
            .execute("DELETE FROM drafts WHERE id = ?1", params![id])?;
        if deleted == 0 {
            return Err(DbError::NotFound(format!("草稿 {id}")));
        }
        Ok(())
    }

    /* ------------------------------ 分发记录 CRUD ------------------------------ */

    pub fn create_dispatch_run(
        &self,
        draft_id: &str,
        group_id: &str,
        platform: &str,
        status: &str,
        message: &str,
    ) -> Result<DispatchRun> {
        if !is_valid_platform(platform) {
            return Err(DbError::InvalidInput(format!("非法平台：{platform}")));
        }
        if !is_valid_dispatch_status(status) {
            return Err(DbError::InvalidInput(format!("非法分发状态：{status}")));
        }
        let id = new_id()?;
        let now = timestamp();
        self.conn.execute(
            "INSERT INTO dispatch_runs (id, draft_id, group_id, platform, status, message, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, draft_id, group_id, platform, status, message, now, now],
        )?;
        self.get_dispatch_run(&id)
    }

    pub fn get_dispatch_run(&self, id: &str) -> Result<DispatchRun> {
        self.conn
            .query_row(
                "SELECT id, draft_id, group_id, platform, status, message, created_at, updated_at
                 FROM dispatch_runs WHERE id = ?1",
                params![id],
                row_to_run,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(format!("分发记录 {id}")))
    }

    pub fn update_dispatch_run(&self, id: &str, status: &str, message: &str) -> Result<DispatchRun> {
        if !is_valid_dispatch_status(status) {
            return Err(DbError::InvalidInput(format!("非法分发状态：{status}")));
        }
        let updated = self.conn.execute(
            "UPDATE dispatch_runs SET status = ?1, message = ?2, updated_at = ?3 WHERE id = ?4",
            params![status, message, timestamp(), id],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(format!("分发记录 {id}")));
        }
        self.get_dispatch_run(id)
    }

    pub fn list_dispatch_runs(&self, group_id: Option<&str>) -> Result<Vec<DispatchRun>> {
        let sql = "SELECT id, draft_id, group_id, platform, status, message, created_at, updated_at
                 FROM dispatch_runs";
        let runs = match group_id {
            Some(group_id) => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("{sql} WHERE group_id = ?1 ORDER BY created_at DESC"))?;
                let rows = stmt.query_map(params![group_id], row_to_run)?;
                rows.collect::<std::result::Result<Vec<_>, _>>()?
            }
            None => {
                let mut stmt = self
                    .conn
                    .prepare(&format!("{sql} ORDER BY created_at DESC"))?;
                let rows = stmt.query_map([], row_to_run)?;
                rows.collect::<std::result::Result<Vec<_>, _>>()?
            }
        };
        Ok(runs)
    }
}

/* ---------------------------------- 行映射 ---------------------------------- */

fn row_to_group(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountGroup> {
    let platforms_json: String = row.get(2)?;
    Ok(AccountGroup {
        id: row.get(0)?,
        name: row.get(1)?,
        enabled_platforms: serde_json::from_str(&platforms_json)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?,
        profile_dir: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

fn row_to_draft(row: &rusqlite::Row<'_>) -> rusqlite::Result<Draft> {
    let media_json: String = row.get(3)?;
    let tags_json: String = row.get(7)?;
    let overrides_json: String = row.get(8)?;
    let json_err = |e: serde_json::Error| rusqlite::Error::ToSqlConversionFailure(Box::new(e));
    Ok(Draft {
        id: row.get(0)?,
        group_id: row.get(1)?,
        content_type: row.get(2)?,
        media_files: serde_json::from_str(&media_json).map_err(json_err)?,
        cover_path: row.get(4)?,
        common_title: row.get(5)?,
        common_body: row.get(6)?,
        common_tags: serde_json::from_str(&tags_json).map_err(json_err)?,
        platform_overrides: serde_json::from_str(&overrides_json).map_err(json_err)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        publish_mode: row.get(11)?,
        scheduled_at: row.get(12)?,
        music_mode: row.get(13)?,
        music_query: row.get(14)?,
        original_declaration: row.get(15)?,
    })
}

fn row_to_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<DispatchRun> {
    Ok(DispatchRun {
        id: row.get(0)?,
        draft_id: row.get(1)?,
        group_id: row.get(2)?,
        platform: row.get(3)?,
        status: row.get(4)?,
        message: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

/* ---------------------------------- 单元测试 ---------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (Db, PathBuf, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("profiles");
        std::fs::create_dir_all(&root).unwrap();
        (Db::open_in_memory().unwrap(), root, dir)
    }

    fn create_group(db: &Db, root: &Path, name: &str) -> AccountGroup {
        db.create_account_group(
            &CreateAccountGroupInput {
                name: name.into(),
                enabled_platforms: vec!["xiaohongshu".into(), "douyin".into()],
            },
            root,
        )
        .unwrap()
    }

    fn draft_input(group_id: &str) -> SaveDraftInput {
        SaveDraftInput {
            id: None,
            group_id: group_id.into(),
            content_type: "image_text".into(),
            media_files: vec!["/media/b.png".into(), "/media/a.png".into()],
            cover_path: None,
            common_title: "通用标题".into(),
            common_body: "通用正文".into(),
            common_tags: vec!["育儿".into(), "日常".into()],
            platform_overrides: HashMap::new(),
            publish_mode: "immediate".into(),
            scheduled_at: None,
            music_mode: "auto_instrumental".into(),
            music_query: None,
            original_declaration: false,
        }
    }

    #[test]
    fn account_group_crud_and_profile_isolation() {
        let (db, root, _tmp) = setup();
        let a = create_group(&db, &root, "默认组");
        let b = create_group(&db, &root, "备用组");
        assert_ne!(a.id, b.id);
        assert_ne!(a.profile_dir, b.profile_dir);
        assert!(Path::new(&a.profile_dir).starts_with(&root));
        assert!(Path::new(&b.profile_dir).starts_with(&root));

        let listed = db.list_account_groups().unwrap();
        assert_eq!(listed.len(), 2);

        let updated = db
            .update_account_group(
                &a.id,
                &UpdateAccountGroupInput {
                    name: Some("新名字".into()),
                    enabled_platforms: Some(vec!["douyin".into()]),
                },
            )
            .unwrap();
        assert_eq!(updated.name, "新名字");
        assert_eq!(updated.enabled_platforms, vec!["douyin"]);
        assert_eq!(updated.profile_dir, a.profile_dir);

        db.delete_account_group(&b.id, &root).unwrap();
        assert_eq!(db.list_account_groups().unwrap().len(), 1);
        assert!(matches!(
            db.delete_account_group(&b.id, &root),
            Err(DbError::NotFound(_))
        ));
        assert!(matches!(
            db.update_account_group("missing", &UpdateAccountGroupInput { name: Some("x".into()), enabled_platforms: None }),
            Err(DbError::NotFound(_))
        ));
    }

    #[test]
    fn invalid_group_input_rejected() {
        let (db, root, _tmp) = setup();
        let empty_platforms = CreateAccountGroupInput {
            name: "x".into(),
            enabled_platforms: vec![],
        };
        assert!(db.create_account_group(&empty_platforms, &root).is_err());
        let bad_platform = CreateAccountGroupInput {
            name: "x".into(),
            enabled_platforms: vec!["weibo".into()],
        };
        assert!(db.create_account_group(&bad_platform, &root).is_err());
        let empty_name = CreateAccountGroupInput {
            name: "  ".into(),
            enabled_platforms: vec!["douyin".into()],
        };
        assert!(db.create_account_group(&empty_name, &root).is_err());
    }

    #[test]
    fn group_id_and_profile_path_safety() {
        for bad in [
            "../evil", "..", "a/b", "a\\b", "", "a.b", "a..b", "/abs", "con", "NUL",
        ] {
            assert!(sanitize_group_id(bad).is_err(), "应拒绝 {bad:?}");
        }
        for good in ["group-a", "DefaultGroup", "默认组", "a_b-1"] {
            assert!(sanitize_group_id(good).is_ok(), "应接受 {good:?}");
        }

        let root = Path::new("/data/profiles");
        assert!(validate_profile_path(root, Path::new("/data/profiles/group-a")).is_ok());
        assert!(validate_profile_path(root, Path::new("/data/profiles/group-a/../group-b")).is_ok());
        for bad in [
            "/data/profiles/../secrets",
            "/data/profiles-evil/group-a",
            "/etc/passwd",
            "/data/profiles/../../etc",
            "relative/path",
            // 强化校验：绝不能接受根目录本身或嵌套子目录
            "/data/profiles",
            "/data/profiles/",
            "/data/profiles/group-a/xiaohongshu",
        ] {
            assert!(
                validate_profile_path(root, Path::new(bad)).is_err(),
                "应拒绝 {bad}"
            );
        }
    }

    #[test]
    fn delete_account_group_removes_profile_dir_and_preserves_other_groups() {
        let (db, root, _tmp) = setup();
        let a = create_group(&db, &root, "组A");
        let b = create_group(&db, &root, "组B");

        let a_dir = PathBuf::from(&a.profile_dir);
        std::fs::create_dir_all(a_dir.join("xiaohongshu").join("Default").join("Cache")).unwrap();
        std::fs::write(
            a_dir.join("xiaohongshu").join("Default").join("Cache").join("data.bin"),
            b"cache",
        )
        .unwrap();
        std::fs::write(a_dir.join("xiaohongshu").join("SingletonLock"), b"lock").unwrap();
        std::fs::create_dir_all(a_dir.join("douyin").join("Default")).unwrap();
        std::fs::write(a_dir.join("douyin").join("Default").join("Cookies"), b"cookie").unwrap();

        let b_dir = PathBuf::from(&b.profile_dir);
        std::fs::create_dir_all(b_dir.join("douyin").join("Default")).unwrap();
        let b_file = b_dir.join("douyin").join("Default").join("Cookies");
        std::fs::write(&b_file, b"keep").unwrap();
        let root_sentinel = root.join("keep-root.txt");
        std::fs::write(&root_sentinel, b"root").unwrap();

        let draft = db.save_draft(&draft_input(&a.id)).unwrap();
        db.create_dispatch_run(&draft.id, &a.id, "douyin", "pending", "")
            .unwrap();

        db.delete_account_group(&a.id, &root).unwrap();

        assert!(!a_dir.exists(), "账号组 A 的 profile_dir 应被彻底删除");
        assert!(b_dir.exists(), "账号组 B 目录必须完好");
        assert_eq!(std::fs::read(&b_file).unwrap(), b"keep");
        assert!(root.exists(), "profiles_root 必须完好");
        assert!(root_sentinel.exists());
        assert!(db.get_account_group(&a.id).is_err());
        assert!(db.get_account_group(&b.id).is_ok());
        assert_eq!(db.list_drafts(Some(&a.id)).unwrap().len(), 0);
        assert_eq!(db.list_dispatch_runs(Some(&a.id)).unwrap().len(), 0);
        assert_eq!(db.list_account_groups().unwrap().len(), 1);
    }

    #[test]
    fn delete_account_group_missing_profile_dir_is_idempotent() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组缺失目录");
        let profile_dir = PathBuf::from(&group.profile_dir);
        assert!(!profile_dir.exists());

        db.delete_account_group(&group.id, &root).unwrap();
        assert!(db.get_account_group(&group.id).is_err());

        // 目录清理函数本身对已缺失目录同样幂等
        remove_group_profile_dir(&root, &group.id, &profile_dir).unwrap();
        remove_group_profile_dir(&root, &group.id, &profile_dir).unwrap();
    }

    #[test]
    fn delete_account_group_rejects_invalid_or_out_of_bounds_paths() {
        let (db, root, _tmp) = setup();
        let root_sentinel = root.join("keep-root.txt");
        std::fs::write(&root_sentinel, b"root").unwrap();
        let outside_sentinel = root.parent().unwrap().join("outside-sentinel.txt");
        std::fs::write(&outside_sentinel, b"outside").unwrap();

        for bad_id in ["", "..", "../evil", "a/b", "a\\b", "CON"] {
            assert!(
                matches!(db.delete_account_group(bad_id, &root), Err(DbError::PathSafety(_))),
                "应拒绝非法账号组 ID {bad_id:?}"
            );
        }

        let group = create_group(&db, &root, "恶意路径组");
        let bad_profiles = [
            root.clone(),
            root.parent().unwrap().to_path_buf(),
            root.join("nested").join("child"),
            root.join("other-group-id"),
            root.join("..").join("outside"),
        ];
        for bad_profile in bad_profiles {
            db.conn
                .execute(
                    "UPDATE account_groups SET profile_dir = ?1 WHERE id = ?2",
                    params![bad_profile.to_string_lossy(), group.id],
                )
                .unwrap();
            let result = db.delete_account_group(&group.id, &root);
            assert!(
                matches!(result, Err(DbError::PathSafety(_))),
                "应拒绝越界/父目录/不匹配路径 {}：{result:?}",
                bad_profile.display()
            );
            assert!(db.get_account_group(&group.id).is_ok(), "拒绝时不得删除 DB 记录");
            assert!(root.exists());
            assert!(root_sentinel.exists());
            assert!(outside_sentinel.exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn delete_account_group_rejects_symlinked_profile_dir() {
        use std::os::unix::fs::symlink;

        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "符号链接组");
        let outside_dir = root.parent().unwrap().join("outside-dir");
        std::fs::create_dir_all(&outside_dir).unwrap();
        let secret = outside_dir.join("secret.txt");
        std::fs::write(&secret, b"secret").unwrap();
        symlink(&outside_dir, Path::new(&group.profile_dir)).unwrap();

        let result = db.delete_account_group(&group.id, &root);
        assert!(
            matches!(result, Err(DbError::PathSafety(_))),
            "符号链接目录必须被拒绝：{result:?}"
        );
        assert!(secret.exists(), "绝不能删除符号链接指向的外部目录内容");
        assert!(db.get_account_group(&group.id).is_ok());
    }

    #[test]
    fn draft_crud_and_foreign_keys() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");

        let draft = db.save_draft(&draft_input(&group.id)).unwrap();
        assert_eq!(draft.media_files, vec!["/media/b.png", "/media/a.png"]);

        // 更新（带 id）
        let mut update = draft_input(&group.id);
        update.id = Some(draft.id.clone());
        update.common_title = "更新后的标题".into();
        let updated = db.save_draft(&update).unwrap();
        assert_eq!(updated.id, draft.id);
        assert_eq!(updated.common_title, "更新后的标题");

        assert_eq!(db.list_drafts(Some(&group.id)).unwrap().len(), 1);
        assert_eq!(db.list_drafts(Some("other")).unwrap().len(), 0);
        assert_eq!(db.list_drafts(None).unwrap().len(), 1);

        // 外键：不存在的账号组
        let orphan = draft_input("missing-group");
        assert!(db.save_draft(&orphan).is_err());

        // 更新不存在的草稿
        let mut missing = draft_input(&group.id);
        missing.id = Some("missing-draft".into());
        assert!(matches!(db.save_draft(&missing), Err(DbError::NotFound(_))));

        // 级联删除：删除账号组后草稿与分发记录一并清理
        db.create_dispatch_run(&draft.id, &group.id, "douyin", "pending", "")
            .unwrap();
        db.delete_account_group(&group.id, &root).unwrap();
        assert_eq!(db.list_drafts(None).unwrap().len(), 0);
        assert_eq!(db.list_dispatch_runs(None).unwrap().len(), 0);

        // 删除草稿
        let group2 = create_group(&db, &root, "组B");
        let draft2 = db.save_draft(&draft_input(&group2.id)).unwrap();
        db.delete_draft(&draft2.id).unwrap();
        assert!(matches!(db.delete_draft(&draft2.id), Err(DbError::NotFound(_))));
    }

    #[test]
    fn dispatch_run_lifecycle() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");
        let draft = db.save_draft(&draft_input(&group.id)).unwrap();

        let run = db
            .create_dispatch_run(&draft.id, &group.id, "xiaohongshu", "launching", "正在拉起")
            .unwrap();
        assert_eq!(run.status, "launching");

        let updated = db
            .update_dispatch_run(&run.id, "ready_for_manual_publish", "请人工核对后手动发布")
            .unwrap();
        assert_eq!(updated.status, "ready_for_manual_publish");
        assert!(updated.updated_at >= run.updated_at);

        let manual = db
            .create_dispatch_run(
                &draft.id,
                &group.id,
                "douyin",
                "manual_ready",
                "文案已复制、素材已就绪，请在打开的页面手动粘贴、上传素材并自行发布。",
            )
            .unwrap();
        assert_eq!(manual.status, "manual_ready");
        assert_eq!(db.list_dispatch_runs(Some(&group.id)).unwrap().len(), 2);
        assert!(db
            .create_dispatch_run(&draft.id, &group.id, "weibo", "pending", "")
            .is_err());
        assert!(db
            .create_dispatch_run(&draft.id, &group.id, "douyin", "published", "")
            .is_err());
        assert!(db.update_dispatch_run(&run.id, "bogus", "").is_err());
        assert!(matches!(
            db.update_dispatch_run("missing", "failed", ""),
            Err(DbError::NotFound(_))
        ));
    }

    #[test]
    fn resolve_platform_content_merges_overrides() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");
        let mut input = draft_input(&group.id);
        input.cover_path = Some("/media/common-cover.png".into());
        input.platform_overrides.insert(
            "xiaohongshu".into(),
            PlatformOverride {
                title: Some("小红书标题".into()),
                body: Some("  ".into()), // 纯空白 → 回退
                tags: Some(vec![]),       // 空数组 → 回退
                cover_path: None,
                ..Default::default()
            },
        );
        input.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                title: None,
                body: Some("抖音正文".into()),
                tags: Some(vec!["抖音话题".into()]),
                cover_path: Some("/media/douyin-cover.png".into()),
                ..Default::default()
            },
        );
        let draft = db.save_draft(&input).unwrap();

        let xhs = resolve_platform_content(&draft, "xiaohongshu");
        assert_eq!(xhs.title, "小红书标题");
        assert_eq!(xhs.body, "通用正文");
        assert_eq!(xhs.tags, vec!["育儿", "日常"]);
        assert_eq!(xhs.cover_path.as_deref(), Some("/media/common-cover.png"));
        assert_eq!(xhs.media_files, vec!["/media/b.png", "/media/a.png"]);

        let douyin = resolve_platform_content(&draft, "douyin");
        assert_eq!(douyin.title, "通用标题");
        assert_eq!(douyin.body, "抖音正文");
        assert_eq!(douyin.tags, vec!["抖音话题"]);
        assert_eq!(douyin.cover_path.as_deref(), Some("/media/douyin-cover.png"));

        // 无覆盖平台：完全回退通用文案
        let mut plain = draft_input(&group.id);
        plain.cover_path = None;
        let plain_draft = db.save_draft(&plain).unwrap();
        let resolved = resolve_platform_content(&plain_draft, "douyin");
        assert_eq!(resolved.title, "通用标题");
        assert_eq!(resolved.cover_path, None);
    }

    /* ------------------------------ V1.1 定时发布 ------------------------------ */

    fn future_iso() -> String {
        (Utc::now() + chrono::Duration::hours(2)).to_rfc3339_opts(SecondsFormat::Millis, true)
    }

    fn draft_struct(
        publish_mode: &str,
        scheduled_at: Option<&str>,
        overrides: HashMap<String, PlatformOverride>,
    ) -> Draft {
        Draft {
            id: "d1".into(),
            group_id: "g1".into(),
            content_type: "image_text".into(),
            media_files: vec!["/media/a.png".into()],
            cover_path: None,
            common_title: "通用标题".into(),
            common_body: "通用正文".into(),
            common_tags: vec!["育儿".into()],
            platform_overrides: overrides,
            publish_mode: publish_mode.into(),
            scheduled_at: scheduled_at.map(|s| s.into()),
            music_mode: "auto_instrumental".into(),
            music_query: None,
            original_declaration: false,
            created_at: "2026-12-22T08:00:00.000Z".into(),
            updated_at: "2026-12-22T08:00:00.000Z".into(),
        }
    }

    #[test]
    fn migration_adds_columns_to_legacy_db() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy.db");
        // 构造 V1 旧库（无 V1.1 新增列），并写入既有数据
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE account_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled_platforms TEXT NOT NULL, profile_dir TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE drafts (id TEXT PRIMARY KEY, group_id TEXT NOT NULL, content_type TEXT NOT NULL, media_files TEXT NOT NULL, cover_path TEXT, common_title TEXT NOT NULL DEFAULT '', common_body TEXT NOT NULL DEFAULT '', common_tags TEXT NOT NULL DEFAULT '[]', platform_overrides TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE dispatch_runs (id TEXT PRIMARY KEY, draft_id TEXT NOT NULL, group_id TEXT NOT NULL, platform TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                "#,
            ).unwrap();
            conn.execute(
                "INSERT INTO account_groups VALUES ('g1','旧组','[\"xiaohongshu\",\"douyin\"]','/profiles/g1','2026-12-22T08:00:00.000Z','2026-12-22T08:00:00.000Z')",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO drafts (id, group_id, content_type, media_files, cover_path, common_title, common_body, common_tags, platform_overrides, created_at, updated_at) VALUES ('d1','g1','image_text','[\"/media/a.png\"]',NULL,'旧标题','旧正文','[]','{}','2026-12-22T08:00:00.000Z','2026-12-22T08:00:00.000Z')",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO dispatch_runs (id, draft_id, group_id, platform, status, message, created_at, updated_at) VALUES ('r1','d1','g1','douyin','ready_for_manual_publish','旧记录','2026-12-22T08:00:00.000Z','2026-12-22T08:00:00.000Z')",
                [],
            ).unwrap();
        }
        // 打开旧库触发平滑迁移：既有数据保留，新列补默认值
        let db = Db::open(&db_path).unwrap();
        let draft = db.get_draft("d1").unwrap();
        assert_eq!(draft.common_title, "旧标题");
        assert_eq!(draft.publish_mode, "immediate");
        assert_eq!(draft.scheduled_at, None);
        assert_eq!(draft.music_mode, "auto_instrumental");
        assert_eq!(draft.music_query, None);
        assert_eq!(draft.original_declaration, false);
        let run = db.get_dispatch_run("r1").unwrap();
        assert_eq!(run.status, "ready_for_manual_publish");
        // 旧库重建 dispatch_runs 后支持新增的 manual_ready 状态
        let manual = db
            .create_dispatch_run("d1", "g1", "douyin", "manual_ready", "待手动粘贴发布")
            .unwrap();
        assert_eq!(manual.status, "manual_ready");
        // 迁移后可正常写入定时与配乐草稿
        let mut input = draft_input("g1");
        input.id = Some("d1".into());
        input.publish_mode = "scheduled".into();
        input.scheduled_at = Some(future_iso());
        input.music_mode = "custom".into();
        input.music_query = Some("极简 钢琴 纯音乐".into());
        input.original_declaration = true;
        let updated = db.save_draft(&input).unwrap();
        assert_eq!(updated.publish_mode, "scheduled");
        assert!(updated.scheduled_at.is_some());
        assert_eq!(updated.music_mode, "custom");
        assert_eq!(updated.music_query.as_deref(), Some("极简 钢琴 纯音乐"));
        assert_eq!(updated.original_declaration, true);
        // 再次打开幂等（不重复 ALTER）
        drop(db);
        let db2 = Db::open(&db_path).unwrap();
        let reopened = db2.get_draft("d1").unwrap();
        assert_eq!(reopened.publish_mode, "scheduled");
        assert_eq!(reopened.music_mode, "custom");
        assert_eq!(reopened.music_query.as_deref(), Some("极简 钢琴 纯音乐"));
        assert_eq!(reopened.original_declaration, true);
    }

    #[test]
    fn scheduled_draft_save_roundtrip() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");
        let mut input = draft_input(&group.id);
        input.publish_mode = "scheduled".into();
        input.scheduled_at = Some(future_iso());
        let draft = db.save_draft(&input).unwrap();
        assert_eq!(draft.publish_mode, "scheduled");
        assert_eq!(draft.scheduled_at, input.scheduled_at);
        let fetched = db.get_draft(&draft.id).unwrap();
        assert_eq!(fetched.publish_mode, "scheduled");
        assert_eq!(fetched.scheduled_at, input.scheduled_at);
        assert_eq!(db.list_drafts(Some(&group.id)).unwrap()[0].publish_mode, "scheduled");

        // 非法 publishMode 拒绝
        let mut bad = draft_input(&group.id);
        bad.publish_mode = "later".into();
        assert!(db.save_draft(&bad).is_err());
        // scheduled 但过去时间拒绝
        let mut past = draft_input(&group.id);
        past.publish_mode = "scheduled".into();
        past.scheduled_at =
            Some((Utc::now() - chrono::Duration::hours(1)).to_rfc3339_opts(SecondsFormat::Millis, true));
        assert!(db.save_draft(&past).is_err());
    }

    #[test]
    fn per_platform_schedule_override_merge() {
        let mut overrides = HashMap::new();
        overrides.insert(
            "xiaohongshu".into(),
            PlatformOverride {
                scheduled_at: Some("2026-12-23T19:30:00+08:00".into()),
                ..Default::default()
            },
        );
        overrides.insert(
            "douyin".into(),
            PlatformOverride {
                scheduled_at: Some("2026-12-23T20:00:00+08:00".into()),
                ..Default::default()
            },
        );
        let draft = draft_struct("scheduled", Some("2026-12-23T18:00:00+08:00"), overrides);
        assert_eq!(
            resolve_platform_content(&draft, "xiaohongshu").scheduled_at.as_deref(),
            Some("2026-12-23T19:30:00+08:00")
        );
        assert_eq!(
            resolve_platform_content(&draft, "douyin").scheduled_at.as_deref(),
            Some("2026-12-23T20:00:00+08:00")
        );

        // immediate 覆盖清空时间；未覆盖平台回退通用定时
        let mut overrides2 = HashMap::new();
        overrides2.insert(
            "douyin".into(),
            PlatformOverride {
                publish_mode: Some("immediate".into()),
                scheduled_at: Some("2026-12-23T20:00:00+08:00".into()),
                ..Default::default()
            },
        );
        let draft2 = draft_struct("scheduled", Some("2026-12-23T18:00:00+08:00"), overrides2);
        let douyin = resolve_platform_content(&draft2, "douyin");
        assert_eq!(douyin.publish_mode, "immediate");
        assert_eq!(douyin.scheduled_at, None);
        assert_eq!(
            resolve_platform_content(&draft2, "xiaohongshu").scheduled_at.as_deref(),
            Some("2026-12-23T18:00:00+08:00")
        );

        // 草稿 immediate 时即便覆盖设置时间也解析为 None
        let draft3 = draft_struct("immediate", None, HashMap::new());
        assert_eq!(resolve_platform_content(&draft3, "douyin").scheduled_at, None);
    }

    #[test]
    fn validate_schedule_time_window() {
        let now = Utc::now();
        let future = (now + chrono::Duration::hours(2)).to_rfc3339_opts(SecondsFormat::Millis, true);
        assert!(validate_schedule_time(&future, now).is_ok());
        let past = (now - chrono::Duration::hours(1)).to_rfc3339_opts(SecondsFormat::Millis, true);
        assert!(validate_schedule_time(&past, now).is_err());
        let soon = (now + chrono::Duration::minutes(1)).to_rfc3339_opts(SecondsFormat::Millis, true);
        assert!(validate_schedule_time(&soon, now).is_err());
        let far = (now + chrono::Duration::days(15)).to_rfc3339_opts(SecondsFormat::Millis, true);
        assert!(validate_schedule_time(&far, now).is_err());
        assert!(validate_schedule_time("not-a-date", now).is_err());
        assert!(validate_schedule_time("", now).is_err());
        // 本地 naive 未来串（+2h）合法
        let local_future = (now + chrono::Duration::hours(2))
            .with_timezone(&chrono::Local)
            .format("%Y-%m-%dT%H:%M")
            .to_string();
        assert!(validate_schedule_time(&local_future, now).is_ok());
    }

    #[test]
    fn platform_tag_limits_and_dedup() {
        assert_eq!(platform_tag_limit("xiaohongshu"), 10);
        assert_eq!(platform_tag_limit("douyin"), 5);
        assert_eq!(platform_tag_limit("unknown"), 10);

        let mut draft = draft_struct("immediate", None, HashMap::new());
        draft.common_tags = vec![
            " #标签1 ".into(),
            "标签2".into(),
            "##标签1".into(),
            "   ".into(),
            "#".into(),
            "标签3".into(),
            "标签4".into(),
            "标签5".into(),
            "标签6".into(),
            "标签7".into(),
            "标签8".into(),
            "标签9".into(),
            "标签10".into(),
            "标签11".into(),
            "标签12".into(),
        ];

        let xhs = resolve_platform_content(&draft, "xiaohongshu");
        assert_eq!(xhs.tags.len(), 10);
        assert_eq!(
            xhs.tags,
            vec![
                "标签1", "标签2", "标签3", "标签4", "标签5", "标签6", "标签7", "标签8", "标签9",
                "标签10"
            ]
        );

        let douyin = resolve_platform_content(&draft, "douyin");
        assert_eq!(douyin.tags.len(), 5);
        assert_eq!(douyin.tags, vec!["标签1", "标签2", "标签3", "标签4", "标签5"]);

        // 平台覆盖标签同样执行清洗、去重与上限截断
        draft.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                tags: Some(vec![
                    "#a".into(),
                    "b".into(),
                    "a".into(),
                    "c".into(),
                    "d".into(),
                    "e".into(),
                    "f".into(),
                ]),
                ..Default::default()
            },
        );
        let douyin_override = resolve_platform_content(&draft, "douyin");
        assert_eq!(douyin_override.tags, vec!["a", "b", "c", "d", "e"]);
    }

    #[test]
    fn music_draft_save_and_override_merge() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");

        let mut input = draft_input(&group.id);
        input.music_mode = "custom".into();
        input.music_query = Some("治愈 吉他 纯音乐".into());
        input.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                music_mode: Some("custom".into()),
                music_query: Some("极简 钢琴 纯音乐".into()),
                ..Default::default()
            },
        );
        input.platform_overrides.insert(
            "xiaohongshu".into(),
            PlatformOverride {
                music_mode: Some("none".into()),
                music_query: Some("不应保留".into()),
                ..Default::default()
            },
        );
        let draft = db.save_draft(&input).unwrap();
        assert_eq!(draft.music_mode, "custom");
        assert_eq!(draft.music_query.as_deref(), Some("治愈 吉他 纯音乐"));

        let fetched = db.get_draft(&draft.id).unwrap();
        assert_eq!(fetched.music_mode, "custom");
        assert_eq!(fetched.music_query.as_deref(), Some("治愈 吉他 纯音乐"));
        assert_eq!(db.list_drafts(Some(&group.id)).unwrap()[0].music_mode, "custom");

        let douyin = resolve_platform_content(&fetched, "douyin");
        assert_eq!(douyin.music_mode, "custom");
        assert_eq!(douyin.music_query.as_deref(), Some("极简 钢琴 纯音乐"));

        let xhs = resolve_platform_content(&fetched, "xiaohongshu");
        assert_eq!(xhs.music_mode, "none");
        assert_eq!(xhs.music_query, None);

        // auto_instrumental 覆盖时 music_query 清空为 None
        let mut auto_draft = fetched.clone();
        auto_draft.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                music_mode: Some("auto_instrumental".into()),
                music_query: Some("忽略自定义词".into()),
                ..Default::default()
            },
        );
        let douyin_auto = resolve_platform_content(&auto_draft, "douyin");
        assert_eq!(douyin_auto.music_mode, "auto_instrumental");
        assert_eq!(douyin_auto.music_query, None);

        // 非法 musicMode 拒绝（草稿通用与平台覆盖均拦截）
        let mut bad_common = draft_input(&group.id);
        bad_common.music_mode = "dj_remix".into();
        assert!(db.save_draft(&bad_common).is_err());

        let mut bad_override = draft_input(&group.id);
        bad_override.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                music_mode: Some("invalid".into()),
                ..Default::default()
            },
        );
        assert!(db.save_draft(&bad_override).is_err());
    }

    #[test]
    fn original_declaration_save_and_platform_override_merge() {
        let (db, root, _tmp) = setup();
        let group = create_group(&db, &root, "组A");

        // 默认 false，写入后持久化并可在列表读取
        let default_draft = db.save_draft(&draft_input(&group.id)).unwrap();
        assert_eq!(default_draft.original_declaration, false);

        let mut input = draft_input(&group.id);
        input.original_declaration = true;
        input.platform_overrides.insert(
            "xiaohongshu".into(),
            PlatformOverride {
                original_declaration: Some(false),
                ..Default::default()
            },
        );
        input.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                original_declaration: Some(true),
                ..Default::default()
            },
        );
        let draft = db.save_draft(&input).unwrap();
        assert_eq!(draft.original_declaration, true);

        let fetched = db.get_draft(&draft.id).unwrap();
        assert_eq!(fetched.original_declaration, true);
        let listed = db.list_drafts(Some(&group.id)).unwrap();
        let listed_draft = listed.iter().find(|item| item.id == draft.id).unwrap();
        assert_eq!(listed_draft.original_declaration, true);

        // 平台覆写优先：小红书关闭、抖音开启；未覆盖平台继承通用 true
        assert_eq!(
            resolve_platform_content(&fetched, "xiaohongshu").original_declaration,
            false
        );
        assert_eq!(
            resolve_platform_content(&fetched, "douyin").original_declaration,
            true
        );

        // 通用关闭时按平台单独开启
        let mut only_douyin = draft_input(&group.id);
        only_douyin.platform_overrides.insert(
            "douyin".into(),
            PlatformOverride {
                original_declaration: Some(true),
                ..Default::default()
            },
        );
        let only_douyin_draft = db.save_draft(&only_douyin).unwrap();
        assert_eq!(only_douyin_draft.original_declaration, false);
        assert_eq!(
            resolve_platform_content(&only_douyin_draft, "douyin").original_declaration,
            true
        );
        assert_eq!(
            resolve_platform_content(&only_douyin_draft, "xiaohongshu").original_declaration,
            false
        );
    }
}