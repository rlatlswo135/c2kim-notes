//! 노트에 넣는 그림(S010). 노트 폴더 맨 위의 숨김 폴더 `.attachments`에 저장하고, 노트에 적힌 경로로 읽는다.
//! 화면은 저장한 경로와 그림의 바이트만 받는다. 붙여넣기·끌어다 놓기·고르기 모두 같은 검사(종류·크기)를 거친다.

use std::collections::hash_map::RandomState;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, Read, Write};
use std::path::{Component, Path};

/// 그림을 모으는 폴더. `.`으로 시작해 목록·검색에 나오지 않는다.
pub const DIR: &str = ".attachments";
/// 파일 하나의 한도. 넘으면 넣지도 보이지도 않는다(줄이거나 다시 압축하지 않는다).
pub const MAX_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Debug)]
pub enum ImageError {
    /// PNG·JPEG·GIF·WebP가 아니다(확장자가 아니라 내용으로 본다).
    Type,
    /// `MAX_BYTES`보다 크다.
    Size,
    Io(io::Error),
}

impl From<io::Error> for ImageError {
    fn from(e: io::Error) -> Self {
        ImageError::Io(e)
    }
}

/// 내용의 앞머리로 본 그림의 확장자. 받지 않는 종류(HEIC·PDF·SVG 포함)면 None.
pub fn image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// 그림을 `.attachments`에 새 이름(`2026-12-05-143012-a1b2.png`)으로 저장하고 노트에 적을 경로(`/.attachments/…`)를 돌려준다.
/// 폴더가 없으면 만든다. 같은 이름이 있으면 덮어쓰지 않고 다른 이름으로 만든다.
pub fn save(root: &Path, bytes: &[u8]) -> Result<String, ImageError> {
    let mut random = RandomState::new().build_hasher();
    let stamp = local_stamp();
    save_with(root, bytes, || {
        random.write_u8(0);
        format!("{stamp}-{:04x}", random.finish() & 0xffff)
    })
}

/// 고르기 창에서 고른 파일을 저장과 같은 검사로 넣는다. 한도를 넘는 파일은 끝까지 읽지 않는다.
pub fn save_file(root: &Path, path: &Path) -> Result<String, ImageError> {
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    save(root, &bytes)
}

fn save_with(root: &Path, bytes: &[u8], mut name: impl FnMut() -> String) -> Result<String, ImageError> {
    if bytes.len() as u64 > MAX_BYTES {
        return Err(ImageError::Size);
    }
    let ext = image_ext(bytes).ok_or(ImageError::Type)?;
    let dir = root.join(DIR);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.is_dir() => {}
        // 링크면 그 안에 쓰지 않는다(노트 폴더 밖에 쓰게 된다).
        Ok(_) => return Err(not_a_folder().into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => match fs::create_dir(&dir) {
            // 여러 장을 함께 넣으면 다른 저장이 먼저 만들었을 수 있다: 그것이 보통 폴더일 때만 잇는다.
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if !fs::symlink_metadata(&dir)?.is_dir() {
                    return Err(not_a_folder().into());
                }
            }
            other => other?,
        },
        Err(e) => return Err(e.into()),
    }
    for _ in 0..100 {
        let file_name = format!("{}.{ext}", name());
        let path = dir.join(&file_name);
        let mut file = match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        // 쓰다가 실패하면 반쯤 쓴 파일을 남기지 않는다.
        if let Err(e) = file.write_all(bytes).and_then(|()| file.sync_all()) {
            let _ = fs::remove_file(&path);
            return Err(e.into());
        }
        return Ok(format!("/{DIR}/{file_name}"));
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "그림 이름이 모두 쓰였다").into())
}

fn not_a_folder() -> io::Error {
    io::Error::other("`.attachments`가 폴더가 아니거나 링크다")
}

/// 노트 폴더 기준 경로(`/` 구분, 앞의 `/` 없이)의 그림을 읽는다. 노트 폴더 밖·링크(중간 폴더 포함)·숨김 경로(맨 위 `.attachments` 안은 빼고)는
/// 거절하고, 저장과 같은 검사(종류·크기)를 거친 것만 돌려준다. 중간 링크를 거절하므로 적힌 경로의 조각이 곧 실제 경로의 조각이다.
pub fn read(root: &Path, rel: &str) -> Result<Vec<u8>, ImageError> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut path = root.to_path_buf();
    for (i, part) in parts.iter().enumerate() {
        let mut components = Path::new(part).components();
        let single = matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none();
        let hidden_ok = i == 0 && *part == DIR && parts.len() > 1;
        if !single || (part.starts_with('.') && !hidden_ok) {
            return Err(invalid_path().into());
        }
        path.push(part);
        // 노트 폴더 안의 링크 폴더로 숨김 폴더(`.mindleaf`·`.trash`)를 열 수 없게 한다.
        if i + 1 < parts.len() && !fs::symlink_metadata(&path)?.is_dir() {
            return Err(invalid_path().into());
        }
    }
    let dir = path.parent().unwrap_or(root);
    if !fs::canonicalize(dir)?.starts_with(fs::canonicalize(root)?) {
        return Err(invalid_path().into());
    }
    let meta = fs::symlink_metadata(&path)?;
    if !meta.is_file() {
        return Err(invalid_path().into());
    }
    if meta.len() > MAX_BYTES {
        return Err(ImageError::Size);
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)?.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(ImageError::Size);
    }
    image_ext(&bytes).ok_or(ImageError::Type)?;
    Ok(bytes)
}

fn invalid_path() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "노트 폴더 밖이거나 읽을 수 없는 그림 경로")
}

/// 지금 시각 `2026-12-05-143012`. 이 기기의 시간대로 본다(UTC로 바꾸면 오전 9시 전 그림이 하루 전 날짜가 된다).
fn local_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let (y, mo, d, h, mi, s) = local_time(secs);
    format!("{y:04}-{mo:02}-{d:02}-{h:02}{mi:02}{s:02}")
}

/// 운영체제의 `localtime_r`로 연·월·일·시·분·초. 시스템 라이브러리 함수를 직접 선언해 쓴다(새 의존성 없음).
#[cfg(unix)]
fn local_time(secs: i64) -> (i32, i32, i32, i32, i32, i32) {
    use std::ffi::{c_char, c_int, c_long};
    #[repr(C)]
    struct Tm {
        sec: c_int,
        min: c_int,
        hour: c_int,
        mday: c_int,
        mon: c_int,
        year: c_int,
        wday: c_int,
        yday: c_int,
        isdst: c_int,
        gmtoff: c_long,
        zone: *const c_char,
    }
    unsafe extern "C" {
        fn localtime_r(time: *const i64, result: *mut Tm) -> *mut Tm;
    }
    let mut tm = std::mem::MaybeUninit::<Tm>::zeroed();
    // SAFETY: `tm`은 `struct tm`과 같은 배치이고, 성공하면 함수가 채운다.
    if unsafe { localtime_r(&secs, tm.as_mut_ptr()) }.is_null() {
        return utc_time(secs);
    }
    let tm = unsafe { tm.assume_init() };
    (tm.year + 1900, tm.mon + 1, tm.mday, tm.hour, tm.min, tm.sec)
}

/// Windows 등(스토리 목록 14번)은 아직 UTC로 둔다.
#[cfg(not(unix))]
fn local_time(secs: i64) -> (i32, i32, i32, i32, i32, i32) {
    utc_time(secs)
}

/// 유닉스 시각을 UTC 날짜로(그레고리력, 1970년 이후).
fn utc_time(secs: i64) -> (i32, i32, i32, i32, i32, i32) {
    let (days, rest) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y as i32, m as i32, d as i32, (rest / 3600) as i32, (rest / 60 % 60) as i32, (rest % 60) as i32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_support::TempDir;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    const JPEG: &[u8] = b"\xff\xd8\xff\xe0\0\x10JFIF";
    const GIF: &[u8] = b"GIF89a\x01\0\x01\0";
    const WEBP: &[u8] = b"RIFF\x24\0\0\0WEBPVP8 ";

    fn notes(t: &TempDir) -> std::path::PathBuf {
        t.dir("notes");
        t.path().join("notes")
    }

    fn files_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    /// `2026-12-05-143012-a1b2` 모양인지.
    fn stamped(stem: &str) -> bool {
        let b = stem.as_bytes();
        let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
        b.len() == 22
            && digits(0..4)
            && b[4] == b'-'
            && digits(5..7)
            && b[7] == b'-'
            && digits(8..10)
            && b[10] == b'-'
            && digits(11..17)
            && b[17] == b'-'
            && b[18..].iter().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    }

    #[test]
    fn a_text_file_named_png_is_not_saved() {
        let t = TempDir::new();
        let root = notes(&t);
        let picked = t.file("메모.png", b"hello");

        assert!(matches!(save_file(&root, &picked), Err(ImageError::Type)));
        assert!(!root.join(DIR).exists());
    }

    #[test]
    fn each_kind_is_saved_as_given_under_a_stamped_name() {
        let t = TempDir::new();
        let root = notes(&t);
        for (bytes, ext) in [(PNG, "png"), (JPEG, "jpg"), (GIF, "gif"), (WEBP, "webp")] {
            let saved = save(&root, bytes).unwrap();
            let name = saved.strip_prefix("/.attachments/").unwrap();
            let (stem, got_ext) = name.rsplit_once('.').unwrap();
            assert!(stamped(stem), "{name}");
            assert_eq!(got_ext, ext);
            assert_eq!(fs::read(root.join(DIR).join(name)).unwrap(), bytes);
        }
        assert_eq!(files_in(&root.join(DIR)).len(), 4);
    }

    #[test]
    fn other_kinds_are_not_saved() {
        let t = TempDir::new();
        let root = notes(&t);
        let heic = b"\0\0\0\x18ftypheic\0\0\0\0";
        for bytes in [&b"hello"[..], b"%PDF-1.7", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>", heic, b""] {
            assert!(matches!(save(&root, bytes), Err(ImageError::Type)));
        }
        assert!(!root.join(DIR).exists());
    }

    #[test]
    fn ten_megabytes_is_the_limit() {
        let t = TempDir::new();
        let root = notes(&t);
        let mut bytes = PNG.to_vec();
        bytes.resize(MAX_BYTES as usize, 0);
        assert!(save(&root, &bytes).is_ok());
        bytes.push(0);
        assert!(matches!(save(&root, &bytes), Err(ImageError::Size)));
        // 고르기로 들어온 파일도 테마 한도가 아니라 같은 10MB다.
        let big = t.file("큰 그림.png", &bytes);
        assert!(matches!(save_file(&root, &big), Err(ImageError::Size)));
        bytes.pop();
        let fits = t.file("딱 맞는 그림.png", &bytes);
        assert!(save_file(&root, &fits).is_ok());
        assert_eq!(files_in(&root.join(DIR)).len(), 2);
    }

    #[test]
    fn a_taken_name_is_never_overwritten() {
        let t = TempDir::new();
        let root = notes(&t);
        t.file("notes/.attachments/가.png", b"old");
        let mut names = ["가", "나"].into_iter();

        let saved = save_with(&root, PNG, || names.next().unwrap().to_string()).unwrap();
        assert_eq!(saved, "/.attachments/나.png");
        assert_eq!(fs::read(root.join(".attachments/가.png")).unwrap(), b"old");
        assert_eq!(fs::read(root.join(".attachments/나.png")).unwrap(), PNG);
    }

    #[test]
    fn a_linked_attachments_folder_is_not_written_into() {
        let t = TempDir::new();
        let root = notes(&t);
        t.dir("밖");
        std::os::unix::fs::symlink(t.path().join("밖"), root.join(DIR)).unwrap();

        assert!(matches!(save(&root, PNG), Err(ImageError::Io(_))));
        assert!(files_in(&t.path().join("밖")).is_empty());
    }

    #[test]
    fn reads_attachments_and_visible_images_in_the_notes_folder() {
        let t = TempDir::new();
        let root = notes(&t);
        t.file("notes/.attachments/a.png", PNG);
        t.file("notes/개발/a.png", JPEG);
        t.file("notes/개발/그림/b.gif", GIF);

        assert_eq!(read(&root, ".attachments/a.png").unwrap(), PNG);
        assert_eq!(read(&root, "개발/a.png").unwrap(), JPEG);
        assert_eq!(read(&root, "개발/그림/b.gif").unwrap(), GIF);
    }

    #[test]
    fn paths_outside_hidden_or_linked_are_not_read() {
        let t = TempDir::new();
        let root = notes(&t);
        t.file("밖.png", PNG);
        t.file("notes/.mindleaf/settings.json", b"{}");
        t.file("notes/.mindleaf/a.png", PNG);
        t.file("notes/.trash/a.png", PNG);
        t.file("notes/.git/a.png", PNG);
        t.file("notes/.attachments/.숨김.png", PNG);
        t.file("notes/개발/a.png", PNG);
        std::os::unix::fs::symlink(t.path().join("밖.png"), root.join("링크.png")).unwrap();
        std::os::unix::fs::symlink(t.path(), root.join("링크 폴더")).unwrap();

        for rel in [
            "../밖.png",
            "개발/../../밖.png",
            "개발/../개발/a.png",
            "/etc/hosts",
            "",
            ".attachments",
            ".mindleaf/settings.json",
            ".mindleaf/a.png",
            ".trash/a.png",
            ".git/a.png",
            "개발/.attachments/a.png",
            ".attachments/.숨김.png",
            "링크.png",
            "링크 폴더/밖.png",
            "개발",
        ] {
            assert!(read(&root, rel).is_err(), "{rel}");
        }
    }

    #[test]
    fn a_linked_folder_inside_the_notes_folder_does_not_open_hidden_folders() {
        let t = TempDir::new();
        let root = notes(&t);
        t.file("notes/.mindleaf/a.png", PNG);
        t.file("notes/.trash/b.png", PNG);
        t.file("notes/개발/c.png", PNG);
        std::os::unix::fs::symlink(root.join(".mindleaf"), root.join("설정")).unwrap();
        std::os::unix::fs::symlink(root.join(".trash"), root.join("개발/휴지통")).unwrap();
        std::os::unix::fs::symlink(root.join("개발"), root.join(".attachments")).unwrap();

        for rel in ["설정/a.png", "개발/휴지통/b.png", ".attachments/c.png"] {
            assert!(read(&root, rel).is_err(), "{rel}");
        }
    }

    #[test]
    fn files_that_are_not_images_or_too_big_are_not_read() {
        let t = TempDir::new();
        let root = notes(&t);
        t.file("notes/메모.png", b"hello");
        let mut big = PNG.to_vec();
        big.resize(MAX_BYTES as usize + 1, 0);
        t.file("notes/큰.png", &big);

        assert!(matches!(read(&root, "메모.png"), Err(ImageError::Type)));
        assert!(matches!(read(&root, "큰.png"), Err(ImageError::Size)));
    }

    #[test]
    fn utc_dates_follow_the_calendar() {
        assert_eq!(utc_time(0), (1970, 1, 1, 0, 0, 0));
        // 2024-02-29 23:59:59 UTC(윤일).
        assert_eq!(utc_time(1_709_251_199), (2024, 2, 29, 23, 59, 59));
        assert_eq!(utc_time(1_796_428_800), (2026, 12, 5, 0, 0, 0));
    }
}
