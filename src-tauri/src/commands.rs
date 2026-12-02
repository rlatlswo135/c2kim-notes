//! 화면이 부르는 Tauri 명령. 보관 폴더 위치만 정하고 일은 `vault`가 한다.

use crate::vault::{self, FileFormat, NoteFile, TreeNode};
use std::path::PathBuf;
use tauri::State;

pub struct VaultRoot(pub PathBuf);

type CommandResult<T> = Result<T, String>;

fn to_message(e: std::io::Error) -> String {
    e.to_string()
}

/// 보관 폴더가 없으면 만든 뒤 트리를 읽는다.
#[tauri::command]
pub async fn list_tree(root: State<'_, VaultRoot>) -> CommandResult<Vec<TreeNode>> {
    vault::ensure_root(&root.0).map_err(to_message)?;
    vault::list_tree(&root.0).map_err(to_message)
}

#[tauri::command]
pub async fn read_note(root: State<'_, VaultRoot>, path: String) -> CommandResult<NoteFile> {
    vault::read_note(&root.0, &path).map_err(to_message)
}

#[tauri::command]
pub async fn write_note(
    root: State<'_, VaultRoot>,
    path: String,
    content: String,
    format: FileFormat,
) -> CommandResult<()> {
    vault::write_note(&root.0, &path, &content, format).map_err(to_message)
}

#[tauri::command]
pub async fn create_note(root: State<'_, VaultRoot>, dir: String) -> CommandResult<String> {
    vault::create_note(&root.0, &dir).map_err(to_message)
}
