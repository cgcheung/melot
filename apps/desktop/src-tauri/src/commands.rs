//! Tauri IPC commands：账号组 / 草稿 / 分发全链路。
//! 所有用户输入先经校验，错误统一映射为 String；禁止对用户输入使用 unwrap()。

use std::path::PathBuf;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::State;

use crate::db::{
    self, AccountGroup, CreateAccountGroupInput, Db, DispatchRun, Draft, SaveDraftInput,
    UpdateAccountGroupInput,
};
use crate::sidecar::{Sidecar, SidecarHandle};

pub struct AppState {
    pub db: Mutex<Db>,
    pub sidecar: Mutex<Option<Sidecar>>,
    pub profiles_root: PathBuf,
    /// Tauri 资源目录（正式版 `.app/Contents/Resources`），用于定位内置 Sidecar。
    pub resource_dir: Option<PathBuf>,
}

impl AppState {
    pub fn shutdown_sidecar(&self) {
        if let Ok(mut guard) = self.sidecar.lock() {
            if let Some(mut sidecar) = guard.take() {
                sidecar.shutdown();
            }
        }
    }
}

fn lock_db<'a>(state: &'a State<'_, AppState>) -> Result<std::sync::MutexGuard<'a, Db>, String> {
    state.db.lock().map_err(|e| format!("数据库锁错误：{e}"))
}

/// 惰性启动 Sidecar 并返回可跨 await 使用的 HTTP 句柄（不持有 Mutex 守卫）。
/// 启动全过程持有 sidecar Mutex：并发发起多次 check_login 时严格串行，
/// 只有第一个调用会拉起 Sidecar 进程，其余调用等待后复用同一句柄，杜绝竞态双启动。
fn sidecar_handle(state: &State<'_, AppState>) -> Result<SidecarHandle, String> {
    let mut guard = state
        .sidecar
        .lock()
        .map_err(|e| format!("Sidecar 锁错误：{e}"))?;
    if guard.is_none() {
        let sidecar = Sidecar::spawn_with_resource_dir(
            &state.profiles_root,
            state.resource_dir.as_deref(),
        )
        .map_err(|e| e.to_string())?;
        *guard = Some(sidecar);
    }
    guard
        .as_ref()
        .map(|sidecar| sidecar.handle())
        .ok_or_else(|| "Sidecar 未就绪".to_string())
}

/// 仅在 Sidecar 已启动时返回 HTTP 句柄（不惰性拉起进程）；未运行时返回 None。
fn running_sidecar_handle(
    state: &State<'_, AppState>,
) -> Result<Option<SidecarHandle>, String> {
    let guard = state
        .sidecar
        .lock()
        .map_err(|e| format!("Sidecar 锁错误：{e}"))?;
    Ok(guard.as_ref().map(|sidecar| sidecar.handle()))
}

fn validate_group_platform(
    state: &State<'_, AppState>,
    group_id: &str,
    platform: &str,
) -> Result<(), String> {
    if !db::is_valid_platform(platform) {
        return Err(format!("非法平台：{platform}"));
    }
    let db = lock_db(state)?;
    let group = db.get_account_group(group_id).map_err(|e| e.to_string())?;
    if !group.enabled_platforms.iter().any(|p| p == platform) {
        return Err(format!("账号组「{}」未启用平台 {platform}", group.name));
    }
    Ok(())
}

/* ---------------------------------- 账号组 ---------------------------------- */

#[tauri::command]
pub fn list_account_groups(state: State<'_, AppState>) -> Result<Vec<AccountGroup>, String> {
    let db = lock_db(&state)?;
    db.list_account_groups().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn create_account_group(
    state: State<'_, AppState>,
    input: CreateAccountGroupInput,
) -> Result<AccountGroup, String> {
    let db = lock_db(&state)?;
    db.create_account_group(&input, &state.profiles_root)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn update_account_group(
    state: State<'_, AppState>,
    id: String,
    input: UpdateAccountGroupInput,
) -> Result<AccountGroup, String> {
    let db = lock_db(&state)?;
    db.update_account_group(&id, &input)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_account_group(state: State<'_, AppState>, id: String) -> Result<(), String> {
    // 删除前先做 ID / 路径归属安全校验，非法输入不触碰 Sidecar 与磁盘。
    db::sanitize_group_id(&id).map_err(|e| e.to_string())?;
    let group = {
        let db = lock_db(&state)?;
        db.get_account_group(&id).map_err(|e| e.to_string())?
    };
    db::validate_group_profile_dir(&state.profiles_root, &id, std::path::Path::new(&group.profile_dir))
        .map_err(|e| e.to_string())?;

    // 若 Sidecar 正在运行，先释放该账号组全部平台的浏览器上下文，避免文件锁或回写已删目录；
    // Sidecar 未启动时安全跳过（不主动拉起进程）。
    if let Some(handle) = running_sidecar_handle(&state)? {
        handle
            .close_account_group_context(&id)
            .await
            .map_err(|e| format!("释放账号组浏览器上下文失败，已取消删除：{e}"))?;
    }

    let db = lock_db(&state)?;
    db.delete_account_group(&id, &state.profiles_root)
        .map_err(|e| e.to_string())
}

/* ---------------------------------- 草稿 ---------------------------------- */

#[tauri::command]
pub fn list_drafts(
    state: State<'_, AppState>,
    group_id: Option<String>,
) -> Result<Vec<Draft>, String> {
    let db = lock_db(&state)?;
    db.list_drafts(group_id.as_deref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_draft(state: State<'_, AppState>, input: SaveDraftInput) -> Result<Draft, String> {
    let db = lock_db(&state)?;
    db.save_draft(&input).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_draft(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let db = lock_db(&state)?;
    db.delete_draft(&id).map_err(|e| e.to_string())
}

/* ---------------------------------- 平台登录与分发 ---------------------------------- */

#[derive(Debug, serde::Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountLoginResponse {
    pub group_id: String,
    pub platform: String,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareResponse {
    pub status: String,
    pub message: String,
    #[serde(default)]
    pub publish_clicked: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCreatorResponse {
    #[allow(dead_code)]
    pub url: String,
    #[allow(dead_code)]
    pub message: String,
}

#[tauri::command]
pub async fn open_platform_login(
    state: State<'_, AppState>,
    group_id: String,
    platform: String,
) -> Result<AccountLoginResponse, String> {
    validate_group_platform(&state, &group_id, &platform)?;
    let handle = sidecar_handle(&state)?;
    let body = serde_json::json!({ "groupId": group_id, "platform": platform });
    handle
        .post_json("/accounts/login", &body)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_platform_status(
    state: State<'_, AppState>,
    group_id: String,
    platform: String,
    silent: Option<bool>,
) -> Result<AccountLoginResponse, String> {
    validate_group_platform(&state, &group_id, &platform)?;
    let handle = sidecar_handle(&state)?;
    let body = serde_json::json!({
        "groupId": group_id,
        "platform": platform,
        "silent": silent.unwrap_or(true),
    });
    handle
        .post_json("/accounts/check-status", &body)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn prepare_dispatch(
    state: State<'_, AppState>,
    draft_id: String,
    platform: String,
) -> Result<DispatchRun, String> {
    if !db::is_valid_platform(&platform) {
        return Err(format!("非法平台：{platform}"));
    }
    let (group_id, content) = {
        let db = lock_db(&state)?;
        let draft = db.get_draft(&draft_id).map_err(|e| e.to_string())?;
        let group = db
            .get_account_group(&draft.group_id)
            .map_err(|e| e.to_string())?;
        if !group.enabled_platforms.iter().any(|p| p == &platform) {
            return Err(format!("账号组「{}」未启用平台 {platform}", group.name));
        }
        let content = db::resolve_platform_content(&draft, &platform);
        // 定时模式下校验解析后的定时时间合法性（未来、≥5min、≤14天）
        if content.publish_mode == "scheduled" {
            if let Some(scheduled_at) = content.scheduled_at.as_deref() {
                db::validate_schedule_time(scheduled_at, chrono::Utc::now())
                    .map_err(|e| e.to_string())?;
            }
        }
        (draft.group_id.clone(), content)
    };

    let run = {
        let db = lock_db(&state)?;
        db.create_dispatch_run(&draft_id, &group_id, &platform, "launching", "正在拉起浏览器并填充…")
            .map_err(|e| e.to_string())?
    };

    let handle = sidecar_handle(&state)?;
    let body = serde_json::json!({
        "groupId": group_id,
        "platform": platform,
        "content": content,
    });
    let result: Result<PrepareResponse, String> = handle
        .post_json("/dispatch/prepare", &body)
        .await
        .map_err(|e| e.to_string());

    let db = lock_db(&state)?;
    match result {
        Ok(response) => {
            // 防御性安全断言：Sidecar 恒返回 publishClicked=false；若异常为 true 立即拦截
            if response.publish_clicked == Some(true) {
                return db
                    .update_dispatch_run(&run.id, "failed", "安全红线异常：Sidecar 报告点击了发布按钮，已拦截。")
                    .map_err(|e| e.to_string());
            }
            db.update_dispatch_run(&run.id, &response.status, &response.message)
                .map_err(|e| e.to_string())
        }
        Err(error) => db
            .update_dispatch_run(&run.id, "failed", &format!("Sidecar 调用失败：{error}"))
            .map_err(|e| e.to_string()),
    }
}

/// 手动发布安全模式：仅打开创作者发布页（不自动上传/填充/点击），
/// 并记录一条 `manual_ready` 分发记录。文案剪贴板写入与素材目录揭示由前端完成后调用。
#[tauri::command]
pub async fn start_manual_dispatch(
    state: State<'_, AppState>,
    draft_id: String,
    platform: String,
) -> Result<DispatchRun, String> {
    if !db::is_valid_platform(&platform) {
        return Err(format!("非法平台：{platform}"));
    }
    let (group_id, content_type, media_files) = {
        let db = lock_db(&state)?;
        let draft = db.get_draft(&draft_id).map_err(|e| e.to_string())?;
        let group = db
            .get_account_group(&draft.group_id)
            .map_err(|e| e.to_string())?;
        if !group.enabled_platforms.iter().any(|p| p == &platform) {
            return Err(format!("账号组「{}」未启用平台 {platform}", group.name));
        }
        if !db::is_valid_content_type(&draft.content_type) {
            return Err(format!("非法内容类型：{}", draft.content_type));
        }
        (draft.group_id.clone(), draft.content_type.clone(), draft.media_files)
    };

    let body = serde_json::json!({
        "groupId": group_id,
        "platform": platform,
        "contentType": content_type,
    });
    let result: Result<OpenCreatorResponse, String> = match sidecar_handle(&state) {
        Ok(handle) => handle
            .post_json("/accounts/open-creator", &body)
            .await
            .map_err(|e| e.to_string()),
        Err(error) => Err(error),
    };

    let db = lock_db(&state)?;
    match result {
        Ok(_response) => {
            let media_summary = media_files.join("、");
            let message = format!(
                "文案已复制、素材已就绪，请在打开的页面手动粘贴、上传素材并自行发布。素材文件：{media_summary}"
            );
            db.create_dispatch_run(&draft_id, &group_id, &platform, "manual_ready", &message)
                .map_err(|e| e.to_string())
        }
        Err(error) => db
            .create_dispatch_run(
                &draft_id,
                &group_id,
                &platform,
                "failed",
                &format!("打开创作者页面失败：{error}"),
            )
            .map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub fn list_dispatch_runs(
    state: State<'_, AppState>,
    group_id: Option<String>,
) -> Result<Vec<DispatchRun>, String> {
    let db = lock_db(&state)?;
    db.list_dispatch_runs(group_id.as_deref())
        .map_err(|e| e.to_string())
}