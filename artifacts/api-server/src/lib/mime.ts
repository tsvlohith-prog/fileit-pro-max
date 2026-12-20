const EXTENSION_MIME_MAP: Record<string, string> = {
  // Documents & Office
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  rtf: "application/rtf",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip",

  // Text, Data & Code
  txt: "text/plain; charset=utf-8",
  text: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  json: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  yaml: "text/yaml; charset=utf-8",
  yml: "text/yaml; charset=utf-8",
  toml: "text/plain; charset=utf-8",
  ini: "text/plain; charset=utf-8",
  env: "text/plain; charset=utf-8",
  conf: "text/plain; charset=utf-8",
  config: "text/plain; charset=utf-8",
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  scss: "text/plain; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  jsx: "text/javascript; charset=utf-8",
  ts: "text/plain; charset=utf-8",
  tsx: "text/plain; charset=utf-8",
  py: "text/plain; charset=utf-8",
  java: "text/plain; charset=utf-8",
  c: "text/plain; charset=utf-8",
  cpp: "text/plain; charset=utf-8",
  h: "text/plain; charset=utf-8",
  rs: "text/plain; charset=utf-8",
  go: "text/plain; charset=utf-8",
  php: "text/plain; charset=utf-8",
  rb: "text/plain; charset=utf-8",
  sql: "text/plain; charset=utf-8",
  sh: "text/plain; charset=utf-8",

  // Images
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",

  // Audio
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wma: "audio/x-ms-wma",

  // Video
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  wmv: "video/x-ms-wmv",
  flv: "video/x-flv",
  m4v: "video/x-m4v",

  // Archives & Packages
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  bz2: "application/x-bzip2",
  xz: "application/x-xz",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  apk: "application/vnd.android.package-archive",
  jar: "application/java-archive",
  whl: "application/zip",
  iso: "application/x-iso9660-image",

  // Fonts
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",

  // Misc Binary
  wasm: "application/wasm",
  exe: "application/vnd.microsoft.portable-executable",
  dmg: "application/x-apple-diskimage",
};

export function getExtensionFromName(fileName: string): string {
  if (!fileName) return "";
  const lower = fileName.toLowerCase().trim();
  if (lower.endsWith(".tar.gz")) return "tgz";
  const lastDot = lower.lastIndexOf(".");
  if (lastDot <= 0 || lastDot === lower.length - 1) return "";
  return lower.slice(lastDot + 1);
}

/**
 * Resolves a reliable, canonical MIME type from filename extension and optional
 * client-supplied MIME header. Browsers frequently send "" or
 * "application/octet-stream" for Word (.docx/.doc), Excel, PowerPoint, and ODF files.
 */
export function resolveMimeType(fileName: string, providedMime?: string): string {
  const cleanProvided = typeof providedMime === "string" ? providedMime.split(";")[0].trim().toLowerCase() : "";
  const ext = getExtensionFromName(fileName);
  const byExt = ext ? EXTENSION_MIME_MAP[ext] : undefined;

  if (byExt) {
    // Prefer canonical extension MIME whenever the browser sends blank, generic, or legacy alias
    if (
      !cleanProvided ||
      cleanProvided === "application/octet-stream" ||
      cleanProvided === "binary/octet-stream" ||
      cleanProvided === "application/x-zip-compressed" ||
      (ext === "docx" && !cleanProvided.includes("wordprocessingml")) ||
      (ext === "xlsx" && !cleanProvided.includes("spreadsheetml")) ||
      (ext === "pptx" && !cleanProvided.includes("presentationml"))
    ) {
      return byExt;
    }
  }

  return cleanProvided || byExt || "application/octet-stream";
}
