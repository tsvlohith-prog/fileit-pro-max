import { createClient } from "@supabase/supabase-js";
import { Readable } from "node:stream";

function getConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for Supabase storage");
  }
  return {
    url,
    serviceRoleKey,
    bucket: process.env.SUPABASE_STORAGE_BUCKET || "fileit",
  };
}

export function isSupabaseStorageEnabled(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

const ensuredBuckets = new Set<string>();

function getClient() {
  const config = getConfig();
  return {
    config,
    client: createClient(config.url, config.serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }),
  };
}

import { resolveMimeType } from "./mime";

async function ensureBucketExists(forceRefresh = false): Promise<void> {
  const { client, config } = getClient();
  if (!forceRefresh && ensuredBuckets.has(config.bucket)) return;

  const { data, error } = await client.storage.getBucket(config.bucket);
  if (!error && data) {
    ensuredBuckets.add(config.bucket);
    return;
  }

  const { error: createError } = await client.storage.createBucket(config.bucket, {
    public: false,
    fileSizeLimit: 524288000, // 500MB
  });

  if (createError && !/already exists/i.test(createError.message)) {
    throw createError;
  }
  ensuredBuckets.add(config.bucket);
}

export async function uploadToSupabase(
  body: Buffer | Readable,
  storagePath: string,
  contentType: string,
  contentLength?: number,
): Promise<void> {
  await ensureBucketExists();
  const { config } = getClient();
  const resolvedType = contentType || resolveMimeType(storagePath);

  if (Buffer.isBuffer(body)) {
    const { client } = getClient();
    let { error } = await client.storage.from(config.bucket).upload(storagePath, body, {
      contentType: resolvedType,
      upsert: true,
    });
    if (error && /bucket.*not found/i.test(error.message)) {
      await ensureBucketExists(true);
      ({ error } = await client.storage.from(config.bucket).upload(storagePath, body, {
        contentType: resolvedType,
        upsert: true,
      }));
    }
    if (error) throw error;
    return;
  }

  // Stream upload directly to Supabase Storage REST endpoint without buffering into RAM
  const encodedPath = storagePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const endpoint = `${config.url.replace(/\/+$/, "")}/storage/v1/object/${encodeURIComponent(config.bucket)}/${encodedPath}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.serviceRoleKey}`,
    apikey: config.serviceRoleKey,
    "Content-Type": resolvedType,
    "x-upsert": "true",
  };
  if (typeof contentLength === "number" && Number.isFinite(contentLength) && contentLength >= 0) {
    headers["Content-Length"] = String(contentLength);
  }

  const webStream = Readable.toWeb(body) as ReadableStream<Uint8Array>;
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: webStream as any,
    // Required by Node/undici when streaming a request body
    duplex: "half",
  } as RequestInit);

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    if (/bucket.*not found/i.test(errText)) {
      await ensureBucketExists(true);
      throw new Error(`Supabase bucket was missing and initialized; please retry upload (${errText})`);
    }
    throw new Error(`Supabase streaming upload failed (HTTP ${res.status}): ${errText}`);
  }
}

export async function createSupabaseUploadUrl(
  storagePath: string,
): Promise<{ token: string; signedUrl: string }> {
  await ensureBucketExists();
  const { client, config } = getClient();
  let { data, error } = await client.storage
    .from(config.bucket)
    .createSignedUploadUrl(storagePath, { upsert: true });

  if (error && /bucket.*not found/i.test(error.message)) {
    await ensureBucketExists(true);
    ({ data, error } = await client.storage
      .from(config.bucket)
      .createSignedUploadUrl(storagePath, { upsert: true }));
  }

  if (error || !data?.token || !data?.signedUrl) {
    throw error || new Error("Could not create a signed upload URL");
  }
  return { token: data.token, signedUrl: data.signedUrl };
}

export async function createSupabaseSignedDownloadUrl(
  storagePath: string,
  downloadFilename?: string,
): Promise<string | null> {
  const { client, config } = getClient();
  const { data, error } = await client.storage
    .from(config.bucket)
    .createSignedUrl(
      storagePath,
      300,
      downloadFilename ? { download: downloadFilename } : undefined,
    );
  if (error || !data?.signedUrl) {
    return null;
  }
  return data.signedUrl;
}

async function fetchSupabaseStream(storagePath: string): Promise<{
  stream: Readable;
  size: number;
  contentType: string;
}> {
  const signedUrl = await createSupabaseSignedDownloadUrl(storagePath);
  if (signedUrl) {
    const upstream = await fetch(signedUrl);
    if (upstream.ok && upstream.body) {
      const lengthHeader = upstream.headers.get("content-length");
      const size = lengthHeader ? parseInt(lengthHeader, 10) || 0 : 0;
      const contentType = resolveMimeType(storagePath, upstream.headers.get("content-type") || undefined);
      const nodeStream = Readable.fromWeb(upstream.body as unknown as import("node:stream/web").ReadableStream);
      return { stream: nodeStream, size, contentType };
    }
  }

  const { client, config } = getClient();
  const { data, error } = await client.storage.from(config.bucket).download(storagePath);
  if (error || !data) throw error || new Error("File not found");
  const webStream = data.stream() as unknown as import("node:stream/web").ReadableStream;
  return {
    stream: Readable.fromWeb(webStream),
    size: data.size || 0,
    contentType: resolveMimeType(storagePath, data.type),
  };
}

function pipeStreamToResponse(
  stream: Readable,
  res: import("express").Response,
  meta: { size: number; contentType: string; downloadName?: string; inlineName?: string },
): void {
  if (meta.downloadName) {
    res.attachment(meta.downloadName);
  } else if (meta.inlineName) {
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(meta.inlineName)}"`);
  }
  res.setHeader("Content-Type", meta.contentType);
  if (meta.size > 0) {
    res.setHeader("Content-Length", String(meta.size));
  }
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  stream.on("error", () => {
    if (!res.headersSent) res.status(502).json({ error: "Upstream stream failed" });
    else res.destroy();
  });
  stream.pipe(res);
}

export async function serveFromSupabase(
  storagePath: string,
  res: import("express").Response,
  options?: { downloadName?: string; inlineName?: string; contentType?: string },
): Promise<void> {
  try {
    const targetName = options?.downloadName || options?.inlineName || storagePath;
    const isBinaryViewerFormat = /\.(docx?|xlsx?|pptx?|rtf|odt|ods|odp|epub|ttf|otf|woff2?|tar|gz|tgz|zip|apk|txt|md|json|xml|csv|tsv)$/i.test(targetName);

    // For inline document/archive/code previews, proxy as a stream so
    // exact Content-Type and same-origin headers are guaranteed without RAM spikes.
    if (!options?.downloadName && isBinaryViewerFormat) {
      const { stream, size, contentType } = await fetchSupabaseStream(storagePath);
      const resolved = resolveMimeType(targetName, options?.contentType || contentType);
      pipeStreamToResponse(stream, res, {
        size,
        contentType: resolved,
        inlineName: options?.inlineName,
      });
      return;
    }

    const signedUrl = await createSupabaseSignedDownloadUrl(
      storagePath,
      options?.downloadName,
    );
    if (signedUrl) {
      res.removeHeader("Content-Disposition");
      res.setHeader("Cache-Control", "private, no-store");
      res.redirect(302, signedUrl);
      return;
    }

    const { stream, size, contentType } = await fetchSupabaseStream(storagePath);
    const resolved = resolveMimeType(targetName, options?.contentType || contentType);
    pipeStreamToResponse(stream, res, {
      size,
      contentType: resolved,
      downloadName: options?.downloadName,
      inlineName: options?.inlineName,
    });
  } catch {
    if (!res.headersSent) {
      res.status(404).json({ error: "File not found" });
    }
  }
}

export async function getSupabaseFileStream(storagePath: string): Promise<{
  stream: Readable;
  size: number;
  contentType: string;
}> {
  return fetchSupabaseStream(storagePath);
}

export async function deleteFromSupabase(storagePath: string): Promise<void> {
  const { client, config } = getClient();
  const { error } = await client.storage.from(config.bucket).remove([storagePath]);
  if (error && !/not found/i.test(error.message)) throw error;
}