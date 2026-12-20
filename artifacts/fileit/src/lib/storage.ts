const CLIENT_MIME_MAP: Record<string, string> = {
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
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  ts: "text/plain",
  tsx: "text/plain",
  jsx: "text/javascript",
  py: "text/plain",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  heic: "image/heic",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  aac: "audio/aac",
  mp4: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  "7z": "application/x-7z-compressed",
  rar: "application/vnd.rar",
  apk: "application/vnd.android.package-archive",
  jar: "application/java-archive",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  wasm: "application/wasm",
};

export function resolveClientMimeType(fileName: string, providedMime?: string): string {
  const cleanProvided = typeof providedMime === "string" ? providedMime.split(";")[0].trim().toLowerCase() : "";
  const lower = (fileName || "").toLowerCase();
  const ext = lower.endsWith(".tar.gz")
    ? "tgz"
    : lower.lastIndexOf(".") > 0
    ? lower.slice(lower.lastIndexOf(".") + 1)
    : "";
  const byExt = ext ? CLIENT_MIME_MAP[ext] : undefined;

  if (byExt) {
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

export function isSupabaseStorage(): boolean {
  return import.meta.env.VITE_STORAGE_PROVIDER === "supabase";
}

export function getSupabaseStoragePath(): string {
  return import.meta.env.VITE_SUPABASE_STORAGE_BUCKET || "fileit";
}

function encodeStorageSegments(storagePath: string): string {
  return storagePath
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function getFileUrl(storagePath: string, password?: string): string {
  const encodedPath = encodeStorageSegments(storagePath);
  const query = password ? `?password=${encodeURIComponent(password)}` : "";
  return `/api/storage/${encodedPath}${query}`;
}

export function getFileDownloadUrl(storagePath: string, password?: string): string {
  const encodedPath = encodeStorageSegments(storagePath);
  const query = password ? `?download=1&password=${encodeURIComponent(password)}` : `?download=1`;
  return `/api/storage/${encodedPath}${query}`;
}

function computeUploadTimeoutMs(fileSizeBytes: number): number {
  const sizeMB = Math.max(1, fileSizeBytes / (1024 * 1024));
  // Minimum 60s, add ~3.5s per MB, capped at 10 minutes for very large image-heavy Word docs
  return Math.min(600_000, Math.max(60_000, Math.round(sizeMB * 3_500 + 30_000)));
}

function extractReadableError(responseText: string, fallback: string): string {
  if (!responseText) return fallback;
  try {
    const parsed = JSON.parse(responseText) as { error?: string; message?: string };
    return parsed.error || parsed.message || fallback;
  } catch {
    const trimmed = responseText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    return trimmed ? trimmed.slice(0, 180) : fallback;
  }
}

function xhrUpload(params: {
  method: "PUT" | "POST";
  url: string;
  body: XMLHttpRequestBodyInit;
  headers?: Record<string, string>;
  timeoutMs: number;
  onProgress?: (percent: number) => void;
}): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(params.method, params.url, true);
    xhr.timeout = params.timeoutMs;

    if (params.headers) {
      for (const [k, v] of Object.entries(params.headers)) {
        xhr.setRequestHeader(k, v);
      }
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0 && params.onProgress) {
        const pct = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
        params.onProgress(pct);
      }
    };

    xhr.onload = () => {
      resolve({ status: xhr.status, responseText: xhr.responseText || "" });
    };

    xhr.onerror = () => {
      reject(new Error("Network connection interrupted during upload. Check your connection and retry."));
    };

    xhr.ontimeout = () => {
      reject(new Error("Upload timed out on this large file. Please retry."));
    };

    xhr.onabort = () => {
      reject(new Error("Upload was cancelled."));
    };

    xhr.send(params.body);
  });
}

export interface UploadProgressOptions {
  onProgress?: (percent: number) => void;
}

export async function uploadFileToStorage(
  file: File,
  options?: UploadProgressOptions,
): Promise<{ storagePath: string; shareToken: string; mimeType: string }> {
  const resolvedMime = resolveClientMimeType(file.name, file.type);
  const timeoutMs = computeUploadTimeoutMs(file.size);

  options?.onProgress?.(2);

  const prepRes = await fetch("/api/upload-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ originalName: file.name, contentType: resolvedMime }),
  });

  if (!prepRes.ok) {
    const errText = await prepRes.text().catch(() => "");
    throw new Error(extractReadableError(errText, `Failed to prepare upload (HTTP ${prepRes.status})`));
  }

  const prep = (await prepRes.json()) as {
    provider?: "supabase" | "local";
    storagePath?: string;
    shareToken?: string;
    signedUrl?: string;
    contentType?: string;
  };

  const finalMime = prep.contentType || resolvedMime;

  // Direct signed upload to Supabase Storage:
  // Send raw File/Blob binary with exact Content-Type (avoids empty-field FormData failures
  // that break large image-heavy Word .docx/.doc uploads).
  if (prep.provider === "supabase" && prep.signedUrl && prep.storagePath && prep.shareToken) {
    const putResult = await xhrUpload({
      method: "PUT",
      url: prep.signedUrl,
      body: file,
      headers: {
        "Content-Type": finalMime,
        "x-upsert": "true",
        "cache-control": "3600",
      },
      timeoutMs,
      onProgress: options?.onProgress,
    });

    if (putResult.status >= 200 && putResult.status < 300) {
      options?.onProgress?.(100);
      return {
        storagePath: prep.storagePath,
        shareToken: prep.shareToken,
        mimeType: finalMime,
      };
    }

    const directErr = extractReadableError(
      putResult.responseText,
      `Direct storage upload failed (HTTP ${putResult.status})`,
    );

    // If it looks like a strict MIME rejection or server-side proxy issue on smaller files,
    // surface the exact reason clearly so the user can retry or inspect it.
    if (putResult.status === 413) {
      throw new Error(`File is too large for storage limit (${(file.size / (1024 * 1024)).toFixed(1)} MB).`);
    }
    throw new Error(directErr);
  }

  // Local / server-proxied disk-buffered upload with real byte progress
  const formData = new FormData();
  const normalizedFile =
    file.type === finalMime ? file : new File([file], file.name, { type: finalMime, lastModified: file.lastModified });
  formData.append("file", normalizedFile);

  const uploadResult = await xhrUpload({
    method: "POST",
    url: "/api/upload",
    body: formData,
    timeoutMs,
    onProgress: options?.onProgress,
  });

  if (uploadResult.status < 200 || uploadResult.status >= 300) {
    throw new Error(
      extractReadableError(uploadResult.responseText, `Upload failed (HTTP ${uploadResult.status})`),
    );
  }

  const data = JSON.parse(uploadResult.responseText) as {
    storagePath: string;
    shareToken: string;
    mimeType?: string;
  };
  options?.onProgress?.(100);
  return {
    storagePath: data.storagePath,
    shareToken: data.shareToken,
    mimeType: data.mimeType || finalMime,
  };
}
