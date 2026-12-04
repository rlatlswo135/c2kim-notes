//! 화면이 부르는 Tauri 명령. 보관 폴더 위치만 정하고 일은 `vault`가 한다.

use crate::vault::{self, FileFormat, NoteFile, TreeNode};
use serde::Serialize;
use std::io;
use std::path::PathBuf;
use tauri::State;

pub struct VaultRoot(pub PathBuf);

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

type CommandResult<T> = Result<T, CommandError>;

/// 보관 폴더가 없으면 만든 뒤 트리를 읽는다.
#[tauri::command]
pub async fn list_tree(root: State<'_, VaultRoot>) -> CommandResult<Vec<TreeNode>> {
    vault::ensure_root(&root.0)?;
    vault::list_tree(&root.0).map_err(CommandError::from)
}

#[tauri::command]
pub async fn read_note(root: State<'_, VaultRoot>, path: String) -> CommandResult<NoteFile> {
    vault::read_note(&root.0, &path).map_err(CommandError::from)
}

#[tauri::command]
pub async fn write_note(
    root: State<'_, VaultRoot>,
    path: String,
    content: String,
    format: FileFormat,
) -> CommandResult<()> {
    vault::write_note(&root.0, &path, &content, format).map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_note(root: State<'_, VaultRoot>, dir: String) -> CommandResult<String> {
    vault::create_note(&root.0, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn create_folder(root: State<'_, VaultRoot>, dir: String) -> CommandResult<String> {
    vault::create_folder(&root.0, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn rename_entry(root: State<'_, VaultRoot>, path: String, name: String) -> CommandResult<String> {
    vault::rename_entry(&root.0, &path, &name).map_err(CommandError::from)
}

#[tauri::command]
pub async fn move_entry(root: State<'_, VaultRoot>, path: String, dir: String) -> CommandResult<String> {
    vault::move_entry(&root.0, &path, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn list_trash(root: State<'_, VaultRoot>) -> CommandResult<Vec<TreeNode>> {
    vault::list_trash(&root.0).map_err(CommandError::from)
}

#[tauri::command]
pub async fn trash_entry(root: State<'_, VaultRoot>, path: String) -> CommandResult<String> {
    vault::trash_entry(&root.0, &path).map_err(CommandError::from)
}

#[tauri::command]
pub async fn restore_entry(root: State<'_, VaultRoot>, name: String, dir: String) -> CommandResult<String> {
    vault::restore_entry(&root.0, &name, &dir).map_err(CommandError::from)
}

#[tauri::command]
pub async fn purge_entry(root: State<'_, VaultRoot>, name: String) -> CommandResult<()> {
    vault::purge_entry(&root.0, &name).map_err(CommandError::from)
}

#[tauri::command]
pub async fn empty_trash(root: State<'_, VaultRoot>) -> CommandResult<()> {
    vault::empty_trash(&root.0).map_err(CommandError::from)
}
