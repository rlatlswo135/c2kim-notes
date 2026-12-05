//! 목록 위 검색창의 찾기. 목록에 보이는 노트의 이름과 본문에서 검색어를 찾는다(색인 없이 찾을 때마다 읽는다).

use crate::vault::{TreeNode, read_note, sort_key};
use serde::Serialize;
use std::io;
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct SearchResult {
    /// 이름에 검색어가 든 노트.
    pub names: Vec<NameHit>,
    /// 본문에 검색어가 든 노트와 그 줄.
    pub bodies: Vec<BodyHit>,
    /// 어느 묶음이든 노트가 한도를 넘어 잘렸다.
    pub truncated: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct NameHit {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct BodyHit {
    pub name: String,
    pub path: String,
    pub lines: Vec<LineHit>,
    /// 보이지 않은 나머지 일치한 줄 수.
    pub more: usize,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct LineHit {
    /// 1부터 센 줄 번호. 편집기가 받는 본문(BOM 없이, 줄 끝 LF)의 줄이다.
    pub line: usize,
    pub text: String,
}

/// 묶음마다 보이는 노트 수.
const NOTE_LIMIT: usize = 50;
/// 노트마다 보이는 일치한 줄 수.
const LINE_LIMIT: usize = 5;

/// 검색어(앞뒤 공백을 뗀 나머지 전체가 한 마디)를 목록에 보이는 노트의 이름과 본문에서 찾는다.
/// 대소문자를 가리지 않고, 이름은 NFC로 맞춰 자모가 풀린 이름도 찾는다. 본문은 마크다운 원문 그대로 찾는다.
/// 읽지 못하는 노트는 본문에서 건너뛴다. 검색어가 비면 빈 결과다. 규칙은 화면의 `store/search.ts`와 같다.
pub fn search_notes(root: &Path, query: &str) -> io::Result<SearchResult> {
    let needle = fold(&query.trim().nfc().collect::<String>());
    if needle.is_empty() {
        return Ok(SearchResult::default());
    }
    let mut notes = Vec::new();
    collect_notes(crate::vault::list_tree(root)?, &mut notes);
    // 폴더와 상관없이 노트 이름 순, 이름이 같으면 경로 순.
    notes.sort_by_cached_key(|(name, path)| (sort_key(name).0, path.clone()));

    let mut result = SearchResult::default();
    let mut names: Vec<(bool, NameHit)> = notes
        .iter()
        .filter_map(|(name, path)| {
            let key = fold(&name.nfc().collect::<String>());
            key.contains(&needle).then(|| (key.starts_with(&needle), NameHit { name: name.clone(), path: path.clone() }))
        })
        .collect();
    // 이름이 검색어로 시작하는 것이 먼저(안정 정렬이라 그 안에서는 이름 순이 남는다).
    names.sort_by_key(|(starts, _)| !starts);
    result.truncated = names.len() > NOTE_LIMIT;
    result.names = names.into_iter().take(NOTE_LIMIT).map(|(_, hit)| hit).collect();

    for (name, path) in &notes {
        let Ok(note) = read_note(root, path) else { continue };
        let found: Vec<_> = note
            .content
            .split('\n')
            .enumerate()
            .filter(|(_, line)| fold(line).contains(&needle))
            .collect();
        if found.is_empty() {
            continue;
        }
        if result.bodies.len() == NOTE_LIMIT {
            result.truncated = true;
            break;
        }
        result.bodies.push(BodyHit {
            name: name.clone(),
            path: path.clone(),
            lines: found.iter().take(LINE_LIMIT).map(|(i, line)| LineHit { line: i + 1, text: line.to_string() }).collect(),
            more: found.len().saturating_sub(LINE_LIMIT),
        });
    }
    Ok(result)
}

/// 트리의 노트를 (이름, 경로)로 모은다.
fn collect_notes(nodes: Vec<TreeNode>, out: &mut Vec<(String, String)>) {
    for node in nodes {
        match node {
            TreeNode::Folder { children, .. } => collect_notes(children, out),
            TreeNode::Note { name, path } => out.push((name, path)),
        }
    }
}

/// 대소문자를 가리지 않는 비교용 글자: 한 글자씩 소문자로 바꾸되, 소문자가 여러 글자가 되는 글자는 그대로 둔다.
/// 글자 수가 바뀌지 않아 화면이 같은 규칙으로 일치한 자리를 다시 찾을 수 있다.
fn fold(text: &str) -> String {
    text.chars()
        .map(|c| {
            let mut lower = c.to_lowercase();
            match (lower.next(), lower.next()) {
                (Some(l), None) => l,
                _ => c,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;

    fn name_paths(result: &SearchResult) -> Vec<&str> {
        result.names.iter().map(|n| n.path.as_str()).collect()
    }

    #[test]
    fn finds_name_stored_as_decomposed_hangul() {
        let t = TempDir::new();
        // Finder가 만든 파일 이름처럼 자모가 풀린(NFD) 이름.
        let nfd: String = unicode_normalization::UnicodeNormalization::nfd("회의록.md").collect();
        t.file(&nfd, "다음 회의는 금요일\n".as_bytes());
        let result = search_notes(t.path(), "회의").unwrap();
        assert_eq!(name_paths(&result), vec![nfd.as_str()]);
    }

    fn body_lines(result: &SearchResult, path: &str) -> Vec<(usize, String)> {
        let hit = result.bodies.iter().find(|b| b.path == path).expect(path);
        hit.lines.iter().map(|l| (l.line, l.text.clone())).collect()
    }

    #[test]
    fn name_and_body_ignore_case_and_use_markdown_source() {
        let t = TempDir::new();
        t.file("Git 명령어.md", b"# git\n\n- `GIT status`\n");
        t.file("링크.md", "**굵게** [문서](https://Example.com/git)\n".as_bytes());
        let result = search_notes(t.path(), "GIT").unwrap();
        assert_eq!(name_paths(&result), vec!["Git 명령어.md"]);
        assert_eq!(body_lines(&result, "Git 명령어.md"), vec![(1, "# git".into()), (3, "- `GIT status`".into())]);
        assert_eq!(body_lines(&result, "링크.md"), vec![(1, "**굵게** [문서](https://Example.com/git)".into())]);
        // 원문 기준: 기호 안의 글자와 링크 주소도 찾는다.
        assert_eq!(search_notes(t.path(), "굵게").unwrap().bodies.len(), 1);
        assert_eq!(search_notes(t.path(), "example.com").unwrap().bodies.len(), 1);
    }

    #[test]
    fn query_is_one_phrase_trimmed_and_blank_finds_nothing() {
        let t = TempDir::new();
        t.file("메모.md", b"git log --oneline\ngit status\n");
        let phrase = search_notes(t.path(), "  git log  ").unwrap();
        assert_eq!(body_lines(&phrase, "메모.md"), vec![(1, "git log --oneline".into())]);
        assert_eq!(phrase, search_notes(t.path(), "git log").unwrap());
        // 가운데 띄어쓰기도 검색어의 일부다(따로 찾지 않는다).
        assert!(search_notes(t.path(), "git oneline").unwrap().bodies.is_empty());
        assert_eq!(search_notes(t.path(), "").unwrap(), SearchResult::default());
        assert_eq!(search_notes(t.path(), "   ").unwrap(), SearchResult::default());
    }

    #[test]
    fn only_listed_notes_are_searched() {
        let t = TempDir::new();
        t.file("보이는 rust.md", b"rust\n");
        t.file(".trash/버린 rust.md", b"rust\n");
        t.file(".mindleaf/settings.json", b"rust");
        t.file(".mindleaf/rust.md", b"rust\n");
        t.file(".git/rust.md", b"rust\n");
        t.file(".숨김 rust.md", b"rust\n");
        t.file("rust.txt", b"rust\n");
        t.dir("rust 폴더");
        let result = search_notes(t.path(), "rust").unwrap();
        assert_eq!(name_paths(&result), vec!["보이는 rust.md"]);
        assert_eq!(result.bodies.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), vec!["보이는 rust.md"]);
    }

    #[test]
    fn unreadable_note_is_skipped_and_others_still_come() {
        let t = TempDir::new();
        t.file("가.md", b"rust\n");
        t.file("나.md", &[0xff, 0xfe, b'r', b'u', b's', b't']);
        t.file("다.md", b"rust\n");
        let result = search_notes(t.path(), "rust").unwrap();
        assert_eq!(result.bodies.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), vec!["가.md", "다.md"]);
    }

    #[test]
    fn order_starts_with_first_then_name_then_path_and_lines_top_down() {
        let t = TempDir::new();
        t.file("나/주간 회의.md", b"x\n");
        t.file("회의록.md", b"x\n");
        t.file("가/주간 회의.md", b"x\n");
        t.file("가/회의.md", b"x\n");
        let result = search_notes(t.path(), "회의").unwrap();
        assert_eq!(name_paths(&result), vec!["가/회의.md", "회의록.md", "가/주간 회의.md", "나/주간 회의.md"]);

        t.file("본문.md", b"a\nhit 1\nb\nhit 2\n");
        t.file("가나.md", b"hit\n");
        let result = search_notes(t.path(), "hit").unwrap();
        assert_eq!(result.bodies.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), vec!["가나.md", "본문.md"]);
        assert_eq!(body_lines(&result, "본문.md"), vec![(2, "hit 1".into()), (4, "hit 2".into())]);
    }

    #[test]
    fn five_lines_per_note_then_count_the_rest() {
        let t = TempDir::new();
        t.file("일곱.md", "일치\n".repeat(7).as_bytes());
        let result = search_notes(t.path(), "일치").unwrap();
        let hit = &result.bodies[0];
        assert_eq!(hit.lines.iter().map(|l| l.line).collect::<Vec<_>>(), vec![1, 2, 3, 4, 5]);
        assert_eq!(hit.more, 2);
        assert!(!result.truncated);
    }

    #[test]
    fn fifty_notes_per_group_then_truncated() {
        let t = TempDir::new();
        for i in 0..60 {
            t.file(&format!("노트 {i:02}.md"), b"note\n");
        }
        let result = search_notes(t.path(), "노트").unwrap();
        assert_eq!(result.names.len(), 50);
        assert_eq!(result.names[0].path, "노트 00.md");
        assert!(result.bodies.is_empty());
        assert!(result.truncated);
        let result = search_notes(t.path(), "note").unwrap();
        assert!(result.names.is_empty());
        assert_eq!(result.bodies.len(), 50);
        assert!(result.truncated);
    }

    #[test]
    fn line_numbers_match_the_editor_text_for_bom_and_crlf() {
        let t = TempDir::new();
        t.file("윈도.md", "\u{feff}# 제목\r\n\r\n찾는 말\r\n끝 찾는 말\r\n".as_bytes());
        let result = search_notes(t.path(), "찾는 말").unwrap();
        let content = read_note(t.path(), "윈도.md").unwrap().content;
        let editor_lines: Vec<&str> = content.split('\n').collect();
        let lines = body_lines(&result, "윈도.md");
        assert_eq!(lines, vec![(3, "찾는 말".into()), (4, "끝 찾는 말".into())]);
        for (line, text) in lines {
            assert_eq!(editor_lines[line - 1], text);
        }
    }
}
