// 노트에 넣는 그림의 규칙(S010). 실제 앱은 Rust `attachments`가 같은 규칙을 따르고, 브라우저 모드의 메모리 저장소가 이것을 쓴다.
// 바꾸면 두 곳을 함께 바꾼다.

/** 그림을 모으는 노트 폴더 맨 위의 숨김 폴더. */
export const ATTACHMENTS_DIR = ".attachments";
/** 파일 하나의 한도. 넘으면 넣지도 보이지도 않는다. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const MIME = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" } as const;
export type ImageExt = keyof typeof MIME;

const startsWith = (bytes: Uint8Array, text: string, at = 0) =>
  bytes.length >= at + text.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

/** 내용의 앞머리로 본 그림의 확장자. 받지 않는 종류(HEIC·PDF·SVG 포함)면 null. */
export function imageExt(bytes: Uint8Array): ImageExt | null {
  if (startsWith(bytes, "\x89PNG\r\n\x1a\n")) return "png";
  if (startsWith(bytes, "\xff\xd8\xff")) return "jpg";
  if (startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a")) return "gif";
  if (startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8)) return "webp";
  return null;
}

export const imageMime = (ext: ImageExt) => MIME[ext];

/** 저장할 그림의 이름(확장자 없이): 넣은 때(이 기기의 시간대)와 임의의 글자 `2026-12-05-143012-a1b2`. */
export function attachmentStem(now = new Date(), random = Math.random): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${date}-${time}-${Math.floor(random() * 0x10000).toString(16).padStart(4, "0")}`;
}

