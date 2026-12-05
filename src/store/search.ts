// 검색창·결과·편집기의 표시가 함께 쓰는 찾는 규칙. Rust `search`와 같다. 바꾸면 두 곳을 함께 바꾼다.

import { compareNames } from "./rules";
import type { SearchResult, TreeNode } from "./types";

/** 묶음마다 보이는 노트 수. */
const NOTE_LIMIT = 50;
/** 노트마다 보이는 일치한 줄 수. */
const LINE_LIMIT = 5;

/**
 * 대소문자를 가리지 않는 비교용 글자: 한 글자씩 소문자로 바꾸되, 바꾸면 길이가 달라지는 글자는 그대로 둔다.
 * 길이가 바뀌지 않으므로 바꾼 글에서 찾은 자리가 원래 글의 자리다.
 */
function fold(text: string): string {
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

/** 찾을 말: 앞뒤 공백을 뗀 나머지 전체(가운데 띄어쓰기 포함)를 NFC로 맞춘 것. 비면 찾지 않는다. */
export function searchNeedle(query: string): string {
  return fold(query.trim().normalize("NFC"));
}

/** `text` 안에서 `needle`(searchNeedle의 결과)이 든 자리들. 겹치지 않게 앞에서부터 찾는다. */
export function findAll(text: string, needle: string): { from: number; to: number }[] {
  if (!needle) return [];
  const hay = fold(text);
  const found: { from: number; to: number }[] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
    found.push({ from: at, to: at + needle.length });
  }
  return found;
}

/**
 * 노트들(목록 순서와 상관없이)의 이름과 본문에서 찾는다. 본문을 읽지 못한 노트(`content`가 null)는 본문에서 건너뛴다.
 * 브라우저 모드의 저장소가 쓴다. 실제 앱은 Rust가 같은 규칙으로 찾는다.
 */
export function searchNotes(notes: { name: string; path: string; content: string | null }[], query: string): SearchResult {
  const needle = searchNeedle(query);
  const result: SearchResult = { names: [], bodies: [], truncated: false };
  if (!needle) return result;
  const sorted = [...notes].sort((a, b) => compareNames(a.name, b.name) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const names = sorted.filter((n) => fold(n.name.normalize("NFC")).includes(needle));
  const starts = (n: { name: string }) => fold(n.name.normalize("NFC")).startsWith(needle);
  const ordered = [...names.filter(starts), ...names.filter((n) => !starts(n))];
  result.truncated = ordered.length > NOTE_LIMIT;
  result.names = ordered.slice(0, NOTE_LIMIT).map(({ name, path }) => ({ name, path }));

  for (const { name, path, content } of sorted) {
    if (content === null) continue;
    const found = content
      .split("\n")
      .map((text, i) => ({ line: i + 1, text }))
      .filter(({ text }) => fold(text).includes(needle));
    if (found.length === 0) continue;
    if (result.bodies.length === NOTE_LIMIT) {
      result.truncated = true;
      break;
    }
    result.bodies.push({ name, path, lines: found.slice(0, LINE_LIMIT), more: Math.max(0, found.length - LINE_LIMIT) });
  }
  return result;
}

/** 트리의 노트를 모두(폴더 안까지) 모은다. */
export function treeNotes(nodes: TreeNode[]): { name: string; path: string }[] {
  return nodes.flatMap((n) => (n.kind === "folder" ? treeNotes(n.children) : [{ name: n.name, path: n.path }]));
}
