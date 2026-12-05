// 브라우저 모드의 예시 노트(story.md 검증 계획의 시드). 새로고침하면 이 상태로 돌아간다.

export const SEED_DIRS = ["개발", "개발/rust", "일상", ".git"];

export const SEED_FILES: Record<string, string> = {
  "시작하기.md": [
    "# 시작하기",
    "",
    "Mindleaf에 오신 것을 환영합니다.",
    "",
    "- 왼쪽 목록에서 노트를 고르면 바로 편집할 수 있습니다.",
    "- 입력을 멈추면 1초 뒤 자동으로 저장됩니다. 저장 버튼은 없습니다.",
    "- `새 노트`(⌘N, Windows는 Ctrl+N)로 노트를 만듭니다.",
    "- 커서가 있는 줄은 마크다운 원문이, 그 밖의 줄은 꾸며진 모습이 보입니다.",
    "",
    "노트는 문서 폴더의 `Mindleaf`에 마크다운 파일로 남습니다.",
    "",
  ].join("\n"),
  "읽을 것.md": ["# 읽을 것", "", "- [ ] Rust 책 4장", "- [x] Tauri 2 문서", ""].join("\n"),
  "메모.txt": "숨겨져야 하는 파일",
  ".git/config": "[core]\n",
  "개발/git 명령어.md": [
    "# git 명령어",
    "",
    "- `git status`: 바뀐 파일 보기",
    "- `git log --oneline`: 짧은 기록",
    "",
  ].join("\n"),
  "개발/문법 모음.md": [
    "문법 예시",
    "# 큰 제목",
    "## 중간 제목",
    "### 작은 제목",
    "**굵게**",
    "*기울임*",
    "~~취소~~",
    "`코드`",
    "```",
    "let x = 1;",
    "```",
    "- 글머리",
    "1. 번호",
    "- [ ] 할 일",
    "> 인용",
    "[링크](https://example.com)",
    "---",
    "",
  ].join("\n"),
  // `a.png`는 없다(읽지 못한 그림의 모습을 본다).
  "개발/표와 그림.md": [
    "| 이름 | 값 |",
    "| --- | --- |",
    "| a | 1 |",
    "",
    "![시드 그림](/.attachments/seed.png)",
    "",
    "![그림](a.png)",
  ].join("\n"),
  "개발/rust/소유권.md": ["# 소유권", "", "값의 주인은 한 번에 하나다.", ""].join("\n"),
  "일상/장보기.md": "- 우유\n- 달걀\n\n",
};

/** 그림(노트 폴더 기준 경로 → base64). 노트와 다른 자리에 두어 목록·검색에 섞이지 않는다. */
export const SEED_IMAGES: Record<string, string> = {
  // 320x160 PNG: 하늘색 바탕에 언덕과 해.
  ".attachments/seed.png": "iVBORw0KGgoAAAANSUhEUgAAAUAAAACgCAMAAABKfUWuAAAADFBMVEXc7Pd/sGrywU5PhkdsiVcHAAAB8klEQVR42u3YW3LiQBBFwdL0/vfsCH+NbQGSqh8lyLMBbmc0IIiQJEmSJEmSJEmSJFXr3//hyOgx7MCHMO9HMOtHMMmHMO9HEOBiP4JZP4JZP4IAF/sRBAjw3n4EAQIECFAAAQIEKIAAAQKUf2MAAvwcQVAAlwpiyglCygkiArhUEFCKEE5OEE1OEEyKEErGEIckSZIkSZIkSZIkSTrV9iw8l+kw9rGj2AUPYg89iFuv6DFcq/dphtuw6CFcqvfuhtus8DFcq/d2hNui8CFcqvcGhFuF8H2o4VYqeh9FuNVsfym+DGHBu7nVbn9t/thtvzvxPTjCc8Men5DtVfX5Xh7hIWH2W6Ydra7e4SPsEqa+qNvJ6vGdPcFfrOvPOu1SlfiuneCX1sXHxXa9u16+fcO48sjdst318u0YxvlfLa1LK/n6nOA54CPD1q/bXr4fhnHqZ0vr2835vo/w6g4M5FtgOOAAB95E4/QmEw6Zf+xTaBzfPMJB42Pha88kHDY9CvANJxw5PCrojTUcuzqq8I0iHL056vCNIBy/OCrxdTacMjdq6XUknDQ2yvF1MZy3NArqpQln7oySehnDySOjqt41w/kLo7DeWcMl86I03nHEZdOi3aZydncDrBlAgAABAhRAgAABCiBAgAAFECBAgDrYF/9tnodH/lCQAAAAAElFTkSuQmCC",
};
