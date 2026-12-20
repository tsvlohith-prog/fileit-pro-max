import fs from "node:fs";
import path from "node:path";
import {
  createSupabaseUploadUrl,
  deleteFromSupabase,
  getSupabaseFileStream,
  isSupabaseStorageEnabled,
  serveFromSupabase,
  uploadToSupabase,
} from "./supabaseStorage";

import { resolveMimeType } from "./mime";

function sanitizeStoragePath(storagePath: string): string {
  const normalized = path.posix.normalize(storagePath.replace(/\\/g, "/")).replace(/^\/+/, "");
  if (!normalized || normalized === "." || normalized.startsWith("..") || normalized.includes("\0")) {
    throw new Error("Invalid storage path");
  }
  return normalized;
}

function resolveInsideBase(baseDir: string, relativePath: string): string {
  const baseResolved = path.resolve(baseDir);
  const fullResolved = path.resolve(baseResolved, relativePath);
  if (fullResolved !== baseResolved && !fullResolved.startsWith(baseResolved + path.sep)) {
    throw new Error("Storage path escapes allowed directory");
  }
  return fullResolved;
}

function getLocalFullPath(storagePath: string): string {
  const sanitized = sanitizeStoragePath(storagePath);
  const baseCandidates = [
    process.cwd(),
    path.resolve(process.cwd(), "artifacts/api-server"),
    path.resolve(process.cwd(), ".."),
    "/app/applet",
    "/app/applet/artifacts/api-server",
  ];
  const candidates = baseCandidates.map((base) => resolveInsideBase(base, sanitized));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

function assertNotVercelWithoutSupabase(): void {
  if (process.env.VERCEL && !isSupabaseStorageEnabled()) {
    throw new Error(
      "Supabase Storage (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) must be configured when deployed on Vercel; nothing is stored on Vercel.",
    );
  }
}

export function generateStoragePath(originalName: string): string {
  const timestamp = Date.now();
  const rand = Math.random().toString(36).substring(2, 8);
  const ext = originalName.lastIndexOf(".") > 0
    ? originalName.slice(originalName.lastIndexOf("."))
    : "";
  const base = originalName
    .slice(0, originalName.lastIndexOf(".") > 0 ? originalName.lastIndexOf(".") : originalName.length)
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .slice(0, 60);
  return `uploads/${timestamp}-${rand}-${base}${ext}`;
}

export async function uploadFile(buffer: Buffer, storagePath: string, contentType: string): Promise<void> {
  const safePath = sanitizeStoragePath(storagePath);
  const resolvedType = resolveMimeType(safePath, contentType);
  if (isSupabaseStorageEnabled()) {
    await uploadToSupabase(buffer, safePath, resolvedType);
    return;
  }

  assertNotVercelWithoutSupabase();

  const fullPath = getLocalFullPath(safePath);
  await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.promises.writeFile(fullPath, buffer);
}

export async function uploadFileFromPath(tempFilePath: string, storagePath: string, contentType: string): Promise<void> {
  const safePath = sanitizeStoragePath(storagePath);
  const resolvedType = resolveMimeType(safePath, contentType);
  if (isSupabaseStorageEnabled()) {
    const stat = await fs.promises.stat(tempFilePath);
    const stream = fs.createReadStream(tempFilePath);
    await uploadToSupabase(stream, safePath, resolvedType, stat.size);
    return;
  }

  assertNotVercelWithoutSupabase();

  const fullPath = getLocalFullPath(safePath);
  await fs.promises.mkdir(path.dirname(fullPath), { recursive: true });
  try {
    await fs.promises.rename(tempFilePath, fullPath);
  } catch {
    await fs.promises.copyFile(tempFilePath, fullPath);
  }
}

export async function fileExists(storagePath: string): Promise<boolean> {
  if (isSupabaseStorageEnabled()) {
    try {
      await getSupabaseFileStream(storagePath);
      return true;
    } catch {
      return false;
    }
  }

  if (process.env.VERCEL) return false;

  const fullPath = getLocalFullPath(storagePath);
  return fs.existsSync(fullPath);
}

export async function serveFile(
  storagePath: string,
  res: import("express").Response,
  options?: { downloadName?: string; inlineName?: string; contentType?: string },
): Promise<void> {
  const targetName = options?.downloadName || options?.inlineName || storagePath;
  const resolvedMime = resolveMimeType(targetName, options?.contentType);

  if (isSupabaseStorageEnabled()) {
    await serveFromSupabase(storagePath, res, { ...options, contentType: resolvedMime });
    return;
  }

  if (process.env.VERCEL) {
    res.status(503).json({
      error: "Supabase Storage (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY) is required on Vercel.",
    });
    return;
  }

  const fullPath = getLocalFullPath(storagePath);
  if (!fs.existsSync(fullPath)) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  if (options?.downloadName) {
    res.attachment(options.downloadName);
  } else if (options?.inlineName) {
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(options.inlineName)}"`);
  }
  res.setHeader("Content-Type", resolvedMime);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(fullPath);
}

export async function getStoredFileStream(storagePath: string): Promise<{
  stream: NodeJS.ReadableStream;
  size: number;
  contentType: string;
}> {
  if (isSupabaseStorageEnabled()) {
    return getSupabaseFileStream(storagePath);
  }

  assertNotVercelWithoutSupabase();

  const fullPath = getLocalFullPath(storagePath);
  const stat = await fs.promises.stat(fullPath);
  const contentType = resolveMimeType(fullPath);
  const stream = fs.createReadStream(fullPath);
  return {
    stream,
    size: stat.size,
    contentType,
  };
}

export async function deleteFile(storagePath: string): Promise<void> {
  if (isSupabaseStorageEnabled()) {
    await deleteFromSupabase(storagePath);
    return;
  }

  if (process.env.VERCEL) return;

  const fullPath = getLocalFullPath(storagePath);
  try {
    await fs.promises.unlink(fullPath);
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }
}

export async function createUploadUrl(storagePath: string): Promise<{ token: string; signedUrl: string }> {
  if (isSupabaseStorageEnabled()) {
    return createSupabaseUploadUrl(storagePath);
  }
  throw new Error("Signed upload URLs require Supabase Storage configuration");
}
