//! 旧品牌数据目录与数据库文件名的一次性迁移。
//!
//! bundle identifier 从 `com.media-publisher.desktop` 更名为 `com.melot.desktop` 后，
//! macOS 的 `app_data_dir`（`Application Support/<identifier>`）会指向新目录。
//! 启动时在打开数据库之前，将旧目录整体迁移到新位置，保证老用户的 SQLite 数据与
//! 账号组浏览器 Profile 等本地数据不丢失。
//!
//! 说明：本文件是唯一允许出现旧品牌字样的位置（仅用于识别需要迁移的旧路径）。

use std::fs;
use std::path::{Path, PathBuf};

/// 旧 bundle identifier：仅用于在启动时定位旧版 `app_data_dir` 并执行一次性迁移。
const LEGACY_APP_IDENTIFIER: &str = "com.media-publisher.desktop";
/// 旧 sidecar 独立运行默认数据目录名（`~/.media-publisher`）：仅用于迁移到 `~/.melot`。
const LEGACY_HOME_DIR_NAME: &str = ".media-publisher";
/// 旧 SQLite 数据库文件名：仅用于迁移为新的 `melot.db`（含 `-wal`/`-shm` 伴随文件）。
const LEGACY_DB_FILE_NAME: &str = "media-publisher.db";

/// 新 SQLite 数据库文件名。
pub const DB_FILE_NAME: &str = "melot.db";

/// 目录迁移结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirMigrationOutcome {
    /// 旧目录不存在，无需迁移。
    NoLegacyDir,
    /// 新目录已存在，保留现状（不覆盖、不合并、不删除旧目录）。
    AlreadyInitialized,
    /// 已成功从旧目录迁移到新目录。
    Migrated,
}

/// 迁移失败时的明确错误（绝不静默丢数据）。
#[derive(Debug, thiserror::Error)]
pub enum MigrationError {
    #[error("迁移旧数据目录失败（{legacy} -> {current}）：{message}")]
    Directory {
        legacy: String,
        current: String,
        message: String,
    },
    #[error("迁移旧数据目录后校验失败（{legacy} -> {current}）：{message}")]
    Verify {
        legacy: String,
        current: String,
        message: String,
    },
    #[error("迁移旧数据库文件失败（{legacy} -> {current}）：{message}")]
    DbFile {
        legacy: String,
        current: String,
        message: String,
    },
}

fn path_text(path: &Path) -> String {
    path.display().to_string()
}

/// 根据新的 `app_data_dir` 推导旧版 `app_data_dir`（同父目录下的旧 identifier 目录）。
pub fn legacy_app_data_dir(current_data_dir: &Path) -> Option<PathBuf> {
    current_data_dir
        .parent()
        .map(|parent| parent.join(LEGACY_APP_IDENTIFIER))
}

/// 返回 `(旧 ~/.media-publisher, 新 ~/.melot)` 目录对。
pub fn legacy_home_data_dirs(home_dir: &Path) -> (PathBuf, PathBuf) {
    (home_dir.join(LEGACY_HOME_DIR_NAME), home_dir.join(".melot"))
}

fn copy_tree(src: &Path, dst: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(src)
        .map_err(|error| format!("读取源路径元数据失败（{}）：{error}", src.display()))?;

    if metadata.is_dir() {
        fs::create_dir_all(dst)
            .map_err(|error| format!("创建目标目录失败（{}）：{error}", dst.display()))?;
        let entries = fs::read_dir(src)
            .map_err(|error| format!("读取源目录失败（{}）：{error}", src.display()))?;
        for entry in entries {
            let entry =
                entry.map_err(|error| format!("遍历源目录失败（{}）：{error}", src.display()))?;
            let child_src = entry.path();
            let child_dst = dst.join(entry.file_name());
            copy_tree(&child_src, &child_dst)?;
        }
        Ok(())
    } else if metadata.file_type().is_symlink() {
        #[cfg(unix)]
        {
            let target = fs::read_link(src)
                .map_err(|error| format!("读取符号链接失败（{}）：{error}", src.display()))?;
            std::os::unix::fs::symlink(&target, dst)
                .map_err(|error| format!("创建符号链接失败（{}）：{error}", dst.display()))?;
            Ok(())
        }
        #[cfg(not(unix))]
        {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|error| {
                    format!("创建目标父目录失败（{}）：{error}", parent.display())
                })?;
            }
            fs::copy(src, dst)
                .map_err(|error| format!("复制文件失败（{}）：{error}", src.display()))?;
            Ok(())
        }
    } else if metadata.is_file() {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("创建目标父目录失败（{}）：{error}", parent.display()))?;
        }
        let copied = fs::copy(src, dst)
            .map_err(|error| format!("复制文件失败（{}）：{error}", src.display()))?;
        if copied != metadata.len() {
            return Err(format!(
                "复制字节数不一致（{} -> {}：期望 {}，实际 {}）",
                src.display(),
                dst.display(),
                metadata.len(),
                copied
            ));
        }
        Ok(())
    } else {
        Err(format!("不支持的目录项类型（{}）", src.display()))
    }
}

fn verify_tree(src: &Path, dst: &Path) -> Result<(), String> {
    let src_meta = fs::symlink_metadata(src)
        .map_err(|error| format!("校验时读取源元数据失败（{}）：{error}", src.display()))?;
    let dst_meta = fs::symlink_metadata(dst)
        .map_err(|error| format!("校验时读取目标元数据失败（{}）：{error}", dst.display()))?;

    if src_meta.is_dir() {
        if !dst_meta.is_dir() {
            return Err(format!("目标不是目录：{}", dst.display()));
        }
        let mut src_names: Vec<_> = fs::read_dir(src)
            .map_err(|error| format!("校验时读取源目录失败（{}）：{error}", src.display()))?
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name())
            .collect();
        let mut dst_names: Vec<_> = fs::read_dir(dst)
            .map_err(|error| format!("校验时读取目标目录失败（{}）：{error}", dst.display()))?
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name())
            .collect();
        src_names.sort();
        dst_names.sort();
        if src_names != dst_names {
            return Err(format!("目录项不一致：{}", dst.display()));
        }
        for name in src_names {
            verify_tree(&src.join(&name), &dst.join(&name))?;
        }
        Ok(())
    } else if src_meta.file_type().is_symlink() {
        #[cfg(unix)]
        {
            if !dst_meta.file_type().is_symlink() {
                return Err(format!("目标不是符号链接：{}", dst.display()));
            }
            let src_target = fs::read_link(src)
                .map_err(|error| format!("校验时读取源链接失败（{}）：{error}", src.display()))?;
            let dst_target = fs::read_link(dst)
                .map_err(|error| format!("校验时读取目标链接失败（{}）：{error}", dst.display()))?;
            if src_target != dst_target {
                return Err(format!("符号链接目标不一致：{}", dst.display()));
            }
            Ok(())
        }
        #[cfg(not(unix))]
        {
            if !dst_meta.is_file() || src_meta.len() != dst_meta.len() {
                return Err(format!("复制后的文件大小不一致：{}", dst.display()));
            }
            Ok(())
        }
    } else if src_meta.is_file() {
        if !dst_meta.is_file() {
            return Err(format!("目标不是文件：{}", dst.display()));
        }
        if src_meta.len() != dst_meta.len() {
            return Err(format!(
                "文件大小不一致（{}：源 {}，目标 {}）",
                dst.display(),
                src_meta.len(),
                dst_meta.len()
            ));
        }
        Ok(())
    } else {
        Err(format!("不支持的目录项类型（{}）", src.display()))
    }
}

/// 一次性将旧数据目录迁移到新目录。
///
/// - 旧目录不存在：返回 `NoLegacyDir`；
/// - 新目录已存在：返回 `AlreadyInitialized`，不覆盖、不合并、不删除旧目录；
/// - 优先同卷 `rename`；失败时退回「递归复制 + 逐项校验 + 删除旧目录」，
///   失败会清理未完成的新目录并返回明确错误，旧目录保持不变。
pub fn migrate_legacy_dir(
    legacy: &Path,
    current: &Path,
) -> Result<DirMigrationOutcome, MigrationError> {
    if !legacy.exists() {
        return Ok(DirMigrationOutcome::NoLegacyDir);
    }
    if current.exists() {
        return Ok(DirMigrationOutcome::AlreadyInitialized);
    }
    if !legacy.is_dir() {
        return Err(MigrationError::Directory {
            legacy: path_text(legacy),
            current: path_text(current),
            message: "旧数据路径不是目录".to_string(),
        });
    }
    if let Some(parent) = current.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|error| MigrationError::Directory {
                legacy: path_text(legacy),
                current: path_text(current),
                message: format!("创建目标父目录失败：{error}"),
            })?;
        }
    }

    match fs::rename(legacy, current) {
        Ok(()) => Ok(DirMigrationOutcome::Migrated),
        Err(rename_error) => {
            if let Err(copy_error) = copy_tree(legacy, current) {
                let _ = fs::remove_dir_all(current);
                return Err(MigrationError::Directory {
                    legacy: path_text(legacy),
                    current: path_text(current),
                    message: format!("重命名失败（{rename_error}），跨卷复制失败：{copy_error}"),
                });
            }
            if let Err(verify_error) = verify_tree(legacy, current) {
                let _ = fs::remove_dir_all(current);
                return Err(MigrationError::Verify {
                    legacy: path_text(legacy),
                    current: path_text(current),
                    message: verify_error,
                });
            }
            if let Err(remove_error) = fs::remove_dir_all(legacy) {
                return Err(MigrationError::Directory {
                    legacy: path_text(legacy),
                    current: path_text(current),
                    message: format!("新目录已复制并校验通过，但删除旧目录失败：{remove_error}"),
                });
            }
            Ok(DirMigrationOutcome::Migrated)
        }
    }
}

/// 将数据目录内的旧数据库文件（以及 `-wal`/`-shm` 伴随文件）改名为 `melot.db`。
/// 若目标文件已存在则保留两者，绝不覆盖已有数据。返回是否发生了改名。
pub fn migrate_legacy_db_files(data_dir: &Path) -> Result<bool, MigrationError> {
    if !data_dir.exists() {
        return Ok(false);
    }
    let mut migrated = false;
    for suffix in ["", "-wal", "-shm"] {
        let legacy = data_dir.join(format!("{LEGACY_DB_FILE_NAME}{suffix}"));
        let current = data_dir.join(format!("{DB_FILE_NAME}{suffix}"));
        if !legacy.exists() || current.exists() {
            continue;
        }
        fs::rename(&legacy, &current).map_err(|error| MigrationError::DbFile {
            legacy: path_text(&legacy),
            current: path_text(&current),
            message: error.to_string(),
        })?;
        migrated = true;
    }
    Ok(migrated)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_file(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    #[test]
    fn legacy_app_data_dir_replaces_only_identifier() {
        let current = Path::new("/Users/demo/Library/Application Support/com.melot.desktop");
        let legacy = legacy_app_data_dir(current).unwrap();
        assert_eq!(
            legacy,
            Path::new("/Users/demo/Library/Application Support").join(LEGACY_APP_IDENTIFIER)
        );
        assert_ne!(legacy, current);
        assert_eq!(legacy.file_name().unwrap(), LEGACY_APP_IDENTIFIER);
    }

    #[test]
    fn no_legacy_dir_is_noop() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let current = root.path().join("current");

        let outcome = migrate_legacy_dir(&legacy, &current).unwrap();
        assert_eq!(outcome, DirMigrationOutcome::NoLegacyDir);
        assert!(!current.exists());
        assert!(!legacy.exists());
    }

    #[test]
    fn migrates_legacy_dir_when_new_dir_absent() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let current = root.path().join("current");
        write_file(&legacy.join("melot.db"), "sqlite-data");
        write_file(&legacy.join("profiles/group-a/Cookies"), "cookie-data");
        write_file(&legacy.join("profiles/group-a/Preferences"), "prefs-data");

        let outcome = migrate_legacy_dir(&legacy, &current).unwrap();
        assert_eq!(outcome, DirMigrationOutcome::Migrated);
        assert!(!legacy.exists());
        assert_eq!(
            fs::read_to_string(current.join("melot.db")).unwrap(),
            "sqlite-data"
        );
        assert_eq!(
            fs::read_to_string(current.join("profiles/group-a/Cookies")).unwrap(),
            "cookie-data"
        );
        assert_eq!(
            fs::read_to_string(current.join("profiles/group-a/Preferences")).unwrap(),
            "prefs-data"
        );
    }

    #[test]
    fn existing_new_dir_is_never_overwritten_or_deleted() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let current = root.path().join("current");
        write_file(&legacy.join("profiles/old/Cookies"), "old");
        write_file(&current.join("profiles/new/Cookies"), "new");

        let outcome = migrate_legacy_dir(&legacy, &current).unwrap();
        assert_eq!(outcome, DirMigrationOutcome::AlreadyInitialized);
        assert_eq!(
            fs::read_to_string(current.join("profiles/new/Cookies")).unwrap(),
            "new"
        );
        assert!(!current.join("profiles/old").exists());
        assert_eq!(
            fs::read_to_string(legacy.join("profiles/old/Cookies")).unwrap(),
            "old"
        );
    }

    #[test]
    fn migration_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        let legacy = root.path().join("legacy");
        let current = root.path().join("current");
        write_file(&legacy.join("melot.db"), "sqlite-data");

        assert_eq!(
            migrate_legacy_dir(&legacy, &current).unwrap(),
            DirMigrationOutcome::Migrated
        );
        assert_eq!(
            migrate_legacy_dir(&legacy, &current).unwrap(),
            DirMigrationOutcome::NoLegacyDir
        );
        assert_eq!(
            fs::read_to_string(current.join("melot.db")).unwrap(),
            "sqlite-data"
        );
    }

    #[test]
    fn copy_fallback_produces_verifiable_tree() {
        let root = tempfile::tempdir().unwrap();
        let src = root.path().join("src");
        let dst = root.path().join("dst");
        write_file(&src.join("melot.db"), "db");
        write_file(&src.join("profiles/a/b"), "profile");

        copy_tree(&src, &dst).unwrap();
        verify_tree(&src, &dst).unwrap();
        assert_eq!(
            fs::read_to_string(dst.join("profiles/a/b")).unwrap(),
            "profile"
        );

        write_file(&dst.join("profiles/a/b"), "corrupted-longer");
        assert!(verify_tree(&src, &dst).is_err());
    }

    #[test]
    fn legacy_db_files_are_renamed_with_sidecars() {
        let root = tempfile::tempdir().unwrap();
        let data_dir = root.path().join("data");
        let legacy_dbs = [
            format!("{LEGACY_DB_FILE_NAME}"),
            format!("{LEGACY_DB_FILE_NAME}-wal"),
            format!("{LEGACY_DB_FILE_NAME}-shm"),
        ];
        write_file(&data_dir.join(&legacy_dbs[0]), "main");
        write_file(&data_dir.join(&legacy_dbs[1]), "wal");
        write_file(&data_dir.join(&legacy_dbs[2]), "shm");

        assert!(migrate_legacy_db_files(&data_dir).unwrap());
        assert!(!data_dir.join(&legacy_dbs[0]).exists());
        assert!(!data_dir.join(&legacy_dbs[1]).exists());
        assert!(!data_dir.join(&legacy_dbs[2]).exists());
        assert_eq!(
            fs::read_to_string(data_dir.join(DB_FILE_NAME)).unwrap(),
            "main"
        );
        assert_eq!(
            fs::read_to_string(data_dir.join(format!("{DB_FILE_NAME}-wal"))).unwrap(),
            "wal"
        );
        assert_eq!(
            fs::read_to_string(data_dir.join(format!("{DB_FILE_NAME}-shm"))).unwrap(),
            "shm"
        );

        // 幂等：再次调用不报错且不改变内容
        assert!(!migrate_legacy_db_files(&data_dir).unwrap());
        assert_eq!(
            fs::read_to_string(data_dir.join(DB_FILE_NAME)).unwrap(),
            "main"
        );
    }

    #[test]
    fn legacy_db_file_migration_does_not_overwrite_existing_new_db() {
        let root = tempfile::tempdir().unwrap();
        let data_dir = root.path().join("data");
        let legacy = data_dir.join(LEGACY_DB_FILE_NAME);
        let current = data_dir.join(DB_FILE_NAME);
        write_file(&legacy, "old");
        write_file(&current, "new");

        assert!(!migrate_legacy_db_files(&data_dir).unwrap());
        assert_eq!(fs::read_to_string(&current).unwrap(), "new");
        assert_eq!(fs::read_to_string(&legacy).unwrap(), "old");
    }
}
