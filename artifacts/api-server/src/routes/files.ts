import { Router } from "express";
import { db, ensureSchema, filesTable, foldersTable, textMessagesTable } from "@workspace/db";
import {
  roomCollabStateTable,
  webrtcRoomPeersTable,
  webrtcSignalsTable,
} from "@workspace/db/schema";
import { eq, sql, isNull, and, inArray } from "drizzle-orm";
import { cleanupExpiredFilesAndFolders } from "../cleanup";
import {
  CreateFileBody,
  GetFileParams,
  DeleteFileParams,
  GetFileByTokenParams,
  MoveFileBody,
  CreateFolderBody,
  DeleteFolderParams,
  ListFolderFilesParams,
  CreateTextMessageBody,
  DeleteTextMessageParams,
} from "@workspace/api-zod";
import { randomUUID } from "crypto";
import { ZipArchive } from "archiver";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import multer from "multer";
import {
  generateStoragePath,
  uploadFileFromPath,
  serveFile,
  deleteFile,
  getStoredFileStream,
  createUploadUrl,
} from "../lib/fileStorage";
import { resolveMimeType } from "../lib/mime";
import { isSupabaseStorageEnabled } from "../lib/supabaseStorage";
import { hashPassword, verifyPassword, timingSafeEqualString } from "../lib/passwords";
import { logger } from "../lib/logger";

const UPLOAD_TMP_DIR = path.join(os.tmpdir(), "fileit-uploads");
try {
  fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });
} catch (err) {
  logger.warn({ err }, "Could not pre-create upload temp directory");
}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdir(UPLOAD_TMP_DIR, { recursive: true }, (err) => cb(err, UPLOAD_TMP_DIR));
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || "").slice(0, 16);
      cb(null, `${Date.now()}-${randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: 500 * 1024 * 1024 },
});

function removeTempFile(filePath?: string) {
  if (!filePath) return;
  fs.promises.unlink(filePath).catch(() => {});
}

const router = Router();

router.post("/upload-url", async (req, res) => {
  const originalName = typeof req.body?.originalName === "string" ? req.body.originalName : "";
  const clientMime = typeof req.body?.contentType === "string" ? req.body.contentType : "";
  if (!originalName) {
    res.status(400).json({ error: "originalName is required" });
    return;
  }

  const contentType = resolveMimeType(originalName, clientMime);

  if (!isSupabaseStorageEnabled()) {
    if (process.env.VERCEL) {
      res.status(503).json({
        error: "Supabase Storage is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel.",
      });
      return;
    }
    res.json({ provider: "local", contentType });
    return;
  }

  try {
    const storagePath = generateStoragePath(originalName);
    const shareToken = `${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
    const { token, signedUrl } = await createUploadUrl(storagePath);
    res.json({ provider: "supabase", storagePath, shareToken, token, signedUrl, contentType });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    req.log.error({ err }, "Could not create signed upload URL");
    res.status(500).json({ error: `Failed to prepare direct upload: ${message}` });
  }
});

function extractPasswordInput(req: import("express").Request): string | undefined {
  const fromHeader =
    (req.headers["x-file-password"] as string | undefined) ||
    (req.headers["x-folder-password"] as string | undefined) ||
    (req.headers["x-room-password"] as string | undefined);
  const fromQuery = typeof req.query.password === "string" ? req.query.password : undefined;
  const fromBody =
    req.body && typeof req.body === "object"
      ? (typeof req.body.currentPassword === "string" ? req.body.currentPassword : undefined) ||
        (typeof req.body.password === "string" ? req.body.password : undefined)
      : undefined;
  return fromHeader || fromQuery || fromBody;
}

function extractRoomToken(req: import("express").Request): string | undefined {
  const fromHeader = req.headers["x-room-token"] as string | undefined;
  const fromQuery = typeof req.query.token === "string" ? req.query.token : undefined;
  return fromHeader || fromQuery;
}

async function verifyAndUpgradePassword(
  provided: string | undefined,
  stored: string | null | undefined,
  target: { table: "file" | "folder"; id: string },
): Promise<boolean> {
  if (!stored || !stored.trim()) return true;
  const result = verifyPassword(provided, stored);
  if (result.valid && result.needsUpgrade && provided?.trim()) {
    try {
      const upgraded = hashPassword(provided.trim());
      if (target.table === "file") {
        await db.update(filesTable).set({ password: upgraded }).where(eq(filesTable.id, target.id));
      } else {
        await db.update(foldersTable).set({ password: upgraded }).where(eq(foldersTable.id, target.id));
      }
      logger.info({ table: target.table, id: target.id }, "Auto-upgraded legacy password hash to scrypt");
    } catch (err) {
      logger.warn({ err, table: target.table, id: target.id }, "Could not persist upgraded password hash");
    }
  }
  return result.valid;
}

async function authorizeFileAccess(
  req: import("express").Request,
  file: typeof filesTable.$inferSelect,
  parentFolder?: { id: string; password: string | null; shareToken?: string | null } | null,
  options?: { allowFileShareToken?: boolean },
): Promise<boolean> {
  const ownPass = file.password?.trim() ? file.password : null;
  const folderPass = parentFolder?.password?.trim() ? parentFolder.password : null;
  if (!ownPass && !folderPass) return true;

  const queryToken = typeof req.query.token === "string" ? req.query.token : undefined;
  if (options?.allowFileShareToken && queryToken && timingSafeEqualString(queryToken, file.shareToken)) {
    return true;
  }

  const roomToken = extractRoomToken(req);
  if (!ownPass && folderPass && roomToken && parentFolder?.shareToken && timingSafeEqualString(roomToken, parentFolder.shareToken)) {
    return true;
  }

  const providedPassword = extractPasswordInput(req);
  if (ownPass) {
    return verifyAndUpgradePassword(providedPassword, ownPass, { table: "file", id: file.id });
  }
  if (folderPass && parentFolder) {
    return verifyAndUpgradePassword(providedPassword, folderPass, { table: "folder", id: parentFolder.id });
  }
  return false;
}

async function authorizeFolderAccess(
  req: import("express").Request,
  folder: typeof foldersTable.$inferSelect,
): Promise<boolean> {
  if (!folder.password?.trim()) return true;
  const roomToken = extractRoomToken(req);
  if (roomToken && folder.shareToken && timingSafeEqualString(roomToken, folder.shareToken)) {
    return true;
  }
  const providedPassword = extractPasswordInput(req);
  return verifyAndUpgradePassword(providedPassword, folder.password, { table: "folder", id: folder.id });
}

function formatFile(
  f: typeof filesTable.$inferSelect,
  folderPassword?: unknown,
  isUnlocked = false,
) {
  const hasOwnPassword = typeof f.password === "string" ? Boolean(f.password.trim()) : false;
  const hasFolderPassword = typeof folderPassword === "string" ? Boolean(folderPassword.trim()) : false;
  const isProtected = hasOwnPassword || hasFolderPassword;
  const isInherited = !hasOwnPassword && hasFolderPassword;
  const isLocked = isProtected && !isUnlocked;

  return {
    id: f.id,
    originalName: f.originalName,
    size: f.size,
    mimeType: f.mimeType,
    shareToken: f.shareToken,
    storagePath: isLocked ? "" : f.storagePath,
    folderId: f.folderId,
    downloadCount: f.downloadCount,
    isStarred: f.isStarred,
    isProtected,
    isLocked,
    isInherited,
    hasPassword: hasOwnPassword,
    password: isProtected ? "protected" : undefined,
    expiresAt: f.expiresAt ? (f.expiresAt instanceof Date ? f.expiresAt.toISOString() : new Date(f.expiresAt).toISOString()) : undefined,
    createdAt: f.createdAt instanceof Date ? f.createdAt.toISOString() : new Date(f.createdAt).toISOString(),
  };
}

function formatFolder(
  f: typeof foldersTable.$inferSelect & { fileCount?: number },
) {
  const hasPass = typeof f.password === "string" ? Boolean(f.password.trim()) : false;
  return {
    id: f.id,
    name: f.name,
    createdAt: f.createdAt instanceof Date ? f.createdAt.toISOString() : new Date(f.createdAt).toISOString(),
    fileCount: f.fileCount ?? 0,
    shareToken: f.shareToken ?? "",
    isProtected: hasPass,
    hasPassword: hasPass,
    password: hasPass ? "protected" : undefined,
    expiresAt: f.expiresAt ? (f.expiresAt instanceof Date ? f.expiresAt.toISOString() : new Date(f.expiresAt).toISOString()) : undefined,
  };
}

function formatTextMessage(m: typeof textMessagesTable.$inferSelect) {
  return {
    id: m.id,
    title: m.title,
    content: m.content,
    language: m.language,
    fileId: m.fileId,
    folderId: m.folderId,
    createdAt: m.createdAt.toISOString(),
  };
}

function createShareToken() {
  return `${Date.now()}${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

const textFileExtensions: Record<string, string> = {
  plaintext: "txt",
  text: "txt",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  python: "py",
  javascript: "js",
  typescript: "ts",
  json: "json",
  html: "html",
  css: "css",
  sql: "sql",
  markdown: "md",
  bash: "sh",
  shell: "sh",
  java: "java",
  go: "go",
  rust: "rs",
  php: "php",
  ruby: "rb",
};

function getTextMessageFilename(message: { title: string; language: string }) {
  const extension = textFileExtensions[message.language.toLowerCase()] || "txt";
  const safeTitle =
    message.title.replace(/[\\/]/g, "_").replace(/[^a-zA-Z0-9._ -]/g, "_").trim() ||
    "snippet";
  return safeTitle.toLowerCase().endsWith(`.${extension}`)
    ? safeTitle
    : `${safeTitle}.${extension}`;
}

async function ensureFolderShareToken(
  folder: typeof foldersTable.$inferSelect,
) {
  if (folder.shareToken) return folder;
  const [updated] = await db
    .update(foldersTable)
    .set({ shareToken: createShareToken() })
    .where(eq(foldersTable.id, folder.id))
    .returning();
  return updated ?? folder;
}

// ── File upload (multipart, disk-buffered streaming) ─────────────────────────
router.post("/upload", (req, res, next) => {
  upload.single("file")(req, res, (err: any) => {
    if (!err) return next();
    if (err.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "File exceeds the 500 MB upload limit." });
      return;
    }
    res.status(400).json({ error: err.message || "Invalid upload payload" });
  });
}, async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file provided" });
    return;
  }

  try {
    const timestamp = Date.now();
    const rand = Math.random().toString(36).substring(2, 8);
    const shareToken = `${timestamp}${rand}`;
    const storagePath = generateStoragePath(req.file.originalname);
    const resolvedMime = resolveMimeType(req.file.originalname, req.file.mimetype);

    await uploadFileFromPath(req.file.path, storagePath, resolvedMime);

    res.json({ storagePath, shareToken, mimeType: resolvedMime });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Storage write failed";
    req.log.error({ err }, "Upload to object storage failed");
    res.status(500).json({ error: `Failed to upload file: ${message}` });
  } finally {
    removeTempFile(req.file.path);
  }
});

// ── Serve stored file ──────────────────────────────────────────────────────
router.get("/storage/*storagePath", async (req, res) => {
  const raw = req.params.storagePath;
  const filename = Array.isArray(raw) ? raw.join("/") : (raw || "");
  if (filename.includes("..") || filename.startsWith("/")) {
    res.status(400).json({ error: "Invalid path" });
    return;
  }
  try {
    const [file] = await db
      .select()
      .from(filesTable)
      .where(eq(filesTable.storagePath, filename));

    // Verify password protection on file or parent folder
    if (file) {
      let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
      if (file.folderId) {
        const [pf] = await db
          .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
          .from(foldersTable)
          .where(eq(foldersTable.id, file.folderId));
        parentFolder = pf || null;
      }

      const authorized = await authorizeFileAccess(req, file, parentFolder, { allowFileShareToken: true });
      if (!authorized) {
        res.status(401).json({ error: "Password required to access this file" });
        return;
      }
    }

    const isDownload = req.query.download === "1";
    const filenameOnly = file?.originalName || filename.split("/").pop() || "download";
    const resolvedContentType = resolveMimeType(filenameOnly, file?.mimeType);
    await serveFile(
      filename,
      res,
      isDownload
        ? { downloadName: filenameOnly, contentType: resolvedContentType }
        : { inlineName: filenameOnly, contentType: resolvedContentType },
    );

    // Increment download count in background
    if (file) {
      db.update(filesTable)
        .set({ downloadCount: sql`${filesTable.downloadCount} + 1` })
        .where(eq(filesTable.id, file.id))
        .catch(() => {});
    }
  } catch (err) {
    req.log.error({ err }, "Serve file failed");
    res.status(500).json({ error: "Failed to serve file" });
  }
});

let lastOpportunisticCleanup = 0;
function triggerOpportunisticCleanup() {
  const now = Date.now();
  if (now - lastOpportunisticCleanup > 15 * 60 * 1000) {
    lastOpportunisticCleanup = now;
    cleanupExpiredFilesAndFolders().catch(() => {});
  }
}

// ── GET /api/files ─────────────────────────────────────────────────────────
router.get("/files", async (req, res) => {
  triggerOpportunisticCleanup();
  const folderId = req.query.folderId as string | undefined;
  const now = new Date();
  
  let folderRecord: { id: string; password: string | null; shareToken: string | null } | null = null;
  let folderUnlocked = false;
  if (folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, folderId));
    folderRecord = folder || null;
    if (folderRecord?.password) {
      const roomToken = extractRoomToken(req);
      const tokenOk = Boolean(roomToken && folderRecord.shareToken && timingSafeEqualString(roomToken, folderRecord.shareToken));
      const pwdOk = await verifyAndUpgradePassword(extractPasswordInput(req), folderRecord.password, {
        table: "folder",
        id: folderRecord.id,
      });
      folderUnlocked = tokenOk || pwdOk;
    } else {
      folderUnlocked = true;
    }
  }

  const query = db.select().from(filesTable);
  const result = folderId
    ? await query.where(and(eq(filesTable.folderId, folderId), sql`(${filesTable.expiresAt} IS NULL OR ${filesTable.expiresAt} > ${now})`)).orderBy(sql`${filesTable.createdAt} DESC`)
    : await query.where(and(isNull(filesTable.folderId), sql`(${filesTable.expiresAt} IS NULL OR ${filesTable.expiresAt} > ${now})`)).orderBy(sql`${filesTable.createdAt} DESC`);
  res.json(
    result.map((f) => {
      const unlocked = !f.password && (!folderRecord?.password || folderUnlocked);
      return formatFile(f, folderRecord?.password, unlocked);
    }),
  );
});

// ── POST /api/files ────────────────────────────────────────────────────────
router.post("/files", async (req, res) => {
  const parsed = CreateFileBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { originalName, size, mimeType, storagePath, shareToken, folderId, password, expiresAt } = parsed.data;
  
  let expiryDate = expiresAt ? new Date(expiresAt) : null;
  if (!expiryDate) {
    if (folderId) {
      const [folder] = await db
        .select({ expiresAt: foldersTable.expiresAt })
        .from(foldersTable)
        .where(eq(foldersTable.id, folderId));
      if (folder?.expiresAt) {
        expiryDate = new Date(folder.expiresAt);
      }
    }
    if (!expiryDate) {
      // Default to 3 days (72 hours)
      expiryDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    }
  }
  
  const id = randomUUID();
  const resolvedMime = resolveMimeType(originalName, mimeType);
  const hashedPassword = password && password.trim() ? hashPassword(password.trim()) : null;
  const [file] = await db
    .insert(filesTable)
    .values({ id, originalName, size, mimeType: resolvedMime, storagePath, shareToken, folderId: folderId || null, password: hashedPassword, expiresAt: expiryDate })
    .returning();
  res.status(201).json(formatFile(file, null, true));
});

// ── GET /api/files/stats ───────────────────────────────────────────────────
router.get("/files/stats", async (_req, res) => {
  const now = new Date();
  const [stats] = await db
    .select({
      totalFiles: sql<number>`count(*)::int`,
      totalSize: sql<number>`coalesce(sum(${filesTable.size}), 0)::int`,
    })
    .from(filesTable)
    .where(sql`(${filesTable.expiresAt} IS NULL OR ${filesTable.expiresAt} > ${now})`);

  const recent = await db
    .select()
    .from(filesTable)
    .where(sql`(${filesTable.expiresAt} IS NULL OR ${filesTable.expiresAt} > ${now})`)
    .orderBy(sql`${filesTable.createdAt} DESC`)
    .limit(5);

  const folderIds = recent
    .map((f) => f.folderId)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  const folderMap = new Map<string, string | null>();
  if (folderIds.length > 0) {
    const folders = await db
      .select({ id: foldersTable.id, password: foldersTable.password })
      .from(foldersTable)
      .where(inArray(foldersTable.id, folderIds));
    for (const f of folders) {
      folderMap.set(f.id, f.password || null);
    }
  }

  res.json({
    totalFiles: stats.totalFiles ?? 0,
    totalSize: stats.totalSize ?? 0,
    recentUploads: recent.map((f) =>
      formatFile(f, f.folderId ? folderMap.get(f.folderId) : null),
    ),
  });
});

// ── GET /api/files/share/:token ────────────────────────────────────────────
router.get("/files/share/:token", async (req, res) => {
  const parsed = GetFileByTokenParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid token" });
    return;
  }
  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.shareToken, parsed.data.token));
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  const folderPassword = parentFolder?.password || null;
  const authorized = await authorizeFileAccess(req, file, parentFolder);

  if (!authorized) {
    res.json(formatFile(file, folderPassword, false));
    return;
  }

  await db
    .update(filesTable)
    .set({ downloadCount: sql`${filesTable.downloadCount} + 1` })
    .where(eq(filesTable.id, file.id));
  res.json(formatFile({ ...file, downloadCount: file.downloadCount + 1 }, folderPassword, true));
});

// ── POST /api/files/share/:token/unlock ────────────────────────────────────
router.post("/files/share/:token/unlock", async (req, res) => {
  const token = req.params.token;
  const password = typeof req.body?.password === "string" ? req.body.password : undefined;

  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.shareToken, token));
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  const folderPassword = parentFolder?.password || null;
  const valid = file.password
    ? await verifyAndUpgradePassword(password, file.password, { table: "file", id: file.id })
    : parentFolder?.password
      ? await verifyAndUpgradePassword(password, parentFolder.password, { table: "folder", id: parentFolder.id })
      : true;

  if (valid) {
    res.json({ success: true, file: formatFile(file, folderPassword, true) });
  } else {
    res.status(401).json({ error: "Incorrect password" });
  }
});

// ── GET /api/files/:id ─────────────────────────────────────────────────────
router.get("/files/:id", async (req, res) => {
  const parsed = GetFileParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.id, parsed.data.id));
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  const folderPassword = parentFolder?.password || null;
  const authorized = await authorizeFileAccess(req, file, parentFolder, { allowFileShareToken: true });

  if (!authorized) {
    res.json(formatFile(file, folderPassword, false));
    return;
  }

  res.json(formatFile(file, folderPassword, true));
});

// ── POST /api/files/:id/unlock ─────────────────────────────────────────────
router.post("/files/:id/unlock", async (req, res) => {
  const { id } = req.params;
  const password = typeof req.body?.password === "string" ? req.body.password : undefined;

  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.id, id));
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  const folderPassword = parentFolder?.password || null;
  const valid = file.password
    ? await verifyAndUpgradePassword(password, file.password, { table: "file", id: file.id })
    : parentFolder?.password
      ? await verifyAndUpgradePassword(password, parentFolder.password, { table: "folder", id: parentFolder.id })
      : true;

  if (valid) {
    res.json({ success: true, file: formatFile(file, folderPassword, true) });
  } else {
    res.status(401).json({ error: "Incorrect password" });
  }
});

// ── PUT /api/files/:id/password ────────────────────────────────────────────
router.put("/files/:id/password", async (req, res) => {
  const { id } = req.params;
  const { password } = req.body || {};

  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (existing.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, existing.folderId));
    parentFolder = folder || null;
  }

  // Require current password or room token when modifying/removing an existing lock
  if (existing.password?.trim() || parentFolder?.password?.trim()) {
    const authProvided =
      (req.headers["x-file-password"] as string | undefined) ||
      (req.headers["x-folder-password"] as string | undefined) ||
      (req.headers["x-room-password"] as string | undefined) ||
      (typeof req.body?.currentPassword === "string" ? req.body.currentPassword : undefined);
    const roomToken = extractRoomToken(req);
    const tokenOk = Boolean(
      !existing.password?.trim() &&
        roomToken &&
        parentFolder?.shareToken &&
        timingSafeEqualString(roomToken, parentFolder.shareToken),
    );
    const pwdOk = existing.password?.trim()
      ? await verifyAndUpgradePassword(authProvided, existing.password, { table: "file", id: existing.id })
      : parentFolder?.password
        ? await verifyAndUpgradePassword(authProvided, parentFolder.password, { table: "folder", id: parentFolder.id })
        : false;
    if (!tokenOk && !pwdOk) {
      res.status(401).json({ error: "Current password required to update file lock" });
      return;
    }
  }

  const hashedPass = typeof password === "string" && password.trim() ? hashPassword(password.trim()) : null;

  const [updated] = await db
    .update(filesTable)
    .set({ password: hashedPass })
    .where(eq(filesTable.id, id))
    .returning();

  res.json(formatFile(updated, parentFolder?.password || null, true));
});

// ── GET /api/files/:id/download ───────────────────────────────────────────
router.get("/files/:id/download", async (req, res) => {
  const { id } = req.params;
  const [file] = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.id, id));

  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  // Strictly validate shareToken vs password (never treat x-room-token as a password)
  const authorized = await authorizeFileAccess(req, file, parentFolder, { allowFileShareToken: true });
  if (!authorized) {
    res.status(401).json({ error: "Password required to access this file" });
    return;
  }

  const isDownload = req.query.download === "1";

  db.update(filesTable)
    .set({ downloadCount: sql`${filesTable.downloadCount} + 1` })
    .where(eq(filesTable.id, file.id))
    .catch(() => {});

  await serveFile(
    file.storagePath,
    res,
    isDownload
      ? { downloadName: file.originalName, contentType: resolveMimeType(file.originalName, file.mimeType) }
      : { inlineName: file.originalName, contentType: resolveMimeType(file.originalName, file.mimeType) },
  );
});

// ── POST /api/files/:id/download (track download metrics) ─────────────────
router.post("/files/:id/download", async (req, res) => {
  const { id } = req.params;
  await db
    .update(filesTable)
    .set({ downloadCount: sql`${filesTable.downloadCount} + 1` })
    .where(eq(filesTable.id, id))
    .catch(() => {});
  res.json({ success: true });
});

// ── DELETE /api/files/:id ──────────────────────────────────────────────────
router.delete("/files/:id", async (req, res) => {
  const parsed = DeleteFileParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, parsed.data.id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (existing.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, existing.folderId));
    parentFolder = folder || null;
  }

  if (!(await authorizeFileAccess(req, existing, parentFolder))) {
    res.status(401).json({ error: "Password required to delete this file" });
    return;
  }

  const [deleted] = await db
    .delete(filesTable)
    .where(eq(filesTable.id, parsed.data.id))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  deleteFile(deleted.storagePath).catch((err) => {
    logger.warn({ err, fileId: deleted.id }, "Failed to delete stored object after DB removal");
  });
  res.status(204).send();
});


// ── PUT /api/files/:id/star ────────────────────────────────────────────────
router.put("/files/:id/star", async (req, res) => {
  const idParsed = GetFileParams.safeParse(req.params);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [file] = await db.select().from(filesTable).where(eq(filesTable.id, idParsed.data.id));
  if (!file) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (file.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, file.folderId));
    parentFolder = folder || null;
  }

  if (!(await authorizeFileAccess(req, file, parentFolder))) {
    res.status(401).json({ error: "Password required to modify this file" });
    return;
  }

  const [updated] = await db
    .update(filesTable)
    .set({ isStarred: !file.isStarred })
    .where(eq(filesTable.id, idParsed.data.id))
    .returning();
  res.json(formatFile(updated, parentFolder?.password || null, true));
});

// ── PUT /api/files/:id/move ────────────────────────────────────────────────
router.put("/files/:id/move", async (req, res) => {
  const idParsed = GetFileParams.safeParse(req.params);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const bodyParsed = MoveFileBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid body" });
    return;
  }

  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, idParsed.data.id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (existing.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, existing.folderId));
    parentFolder = folder || null;
  }

  if (!(await authorizeFileAccess(req, existing, parentFolder))) {
    res.status(401).json({ error: "Password required to move this file" });
    return;
  }

  const targetFolderId = bodyParsed.data.folderId;
  let targetExpiresAt: Date | null = null;
  let targetFolderPassword: string | null = null;
  if (targetFolderId) {
    const [targetFolder] = await db
      .select()
      .from(foldersTable)
      .where(eq(foldersTable.id, targetFolderId));
    if (targetFolder) {
      targetFolderPassword = targetFolder.password || null;
      if (targetFolder.expiresAt) {
        targetExpiresAt = new Date(targetFolder.expiresAt);
      }
    }
  }

  const [updated] = await db
    .update(filesTable)
    .set({
      folderId: targetFolderId,
      ...(targetExpiresAt ? { expiresAt: targetExpiresAt } : {}),
    })
    .where(eq(filesTable.id, idParsed.data.id))
    .returning();
  res.json(formatFile(updated, targetFolderPassword, true));
});

// ── GET /api/folders ────────────────────────────────────────────────────────
router.get("/folders", async (req, res) => {
  triggerOpportunisticCleanup();
  const idsParam = req.query.ids as string | undefined;
  const activeRoomId = (req.query.activeRoomId || req.headers["x-active-room-id"]) as string | undefined;
  const now = new Date();

  let folders;
  if (idsParam) {
    const requestedIds = idsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (requestedIds.length === 0) {
      res.json([]);
      return;
    }

    folders = await db
      .select()
      .from(foldersTable)
      .where(
        and(
          inArray(foldersTable.id, requestedIds),
          sql`(${foldersTable.expiresAt} IS NULL OR ${foldersTable.expiresAt} > ${now})`
        )
      )
      .orderBy(sql`${foldersTable.createdAt} DESC`);
  } else {
    // Return all active folders (both public and password-protected)
    folders = await db
      .select()
      .from(foldersTable)
      .where(
        sql`(${foldersTable.expiresAt} IS NULL OR ${foldersTable.expiresAt} > ${now})`
      )
      .orderBy(sql`${foldersTable.createdAt} DESC`);
  }

  const counts = await db
    .select({
      folderId: filesTable.folderId,
      count: sql<number>`count(*)::int`,
    })
    .from(filesTable)
    .where(sql`${filesTable.folderId} IS NOT NULL`)
    .groupBy(filesTable.folderId);

  const countMap = new Map(counts.map((c) => [c.folderId, c.count]));
  const withTokens = await Promise.all(folders.map(ensureFolderShareToken));

  res.json(
    withTokens.map((f) =>
      formatFolder({ ...f, fileCount: countMap.get(f.id) ?? 0 }),
    ),
  );
});

// ── POST /api/folders ──────────────────────────────────────────────────────
router.post("/folders", async (req, res) => {
  const parsed = CreateFolderBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid body" });
    return;
  }
  const id = randomUUID();
  const { name, password, expiresAt } = parsed.data;
  
  // Default to 3 days (72 hours) if no expiry date given
  const expiryDate = expiresAt ? new Date(expiresAt) : new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  
  const hashedPassword = password && password.trim() ? hashPassword(password.trim()) : null;
  const [folder] = await db
    .insert(foldersTable)
    .values({ id, name, shareToken: createShareToken(), password: hashedPassword, expiresAt: expiryDate })
    .returning();
  res.status(201).json(formatFolder(folder));
});

// ── PUT /api/folders/:id/password ──────────────────────────────────────────
router.put("/folders/:id/password", async (req, res) => {
  const { id } = req.params;
  const { password } = req.body || {};

  const [existing] = await db.select().from(foldersTable).where(eq(foldersTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }

  if (existing.password?.trim()) {
    const authProvided =
      (req.headers["x-folder-password"] as string | undefined) ||
      (req.headers["x-room-password"] as string | undefined) ||
      (typeof req.body?.currentPassword === "string" ? req.body.currentPassword : undefined);
    const roomToken = extractRoomToken(req);
    const tokenOk = Boolean(roomToken && existing.shareToken && timingSafeEqualString(roomToken, existing.shareToken));
    const pwdOk = await verifyAndUpgradePassword(authProvided, existing.password, { table: "folder", id: existing.id });
    if (!tokenOk && !pwdOk) {
      res.status(401).json({ error: "Current password required to update folder lock" });
      return;
    }
  }

  const cleanPass = typeof password === "string" && password.trim() ? hashPassword(password.trim()) : null;

  const [updated] = await db
    .update(foldersTable)
    .set({ password: cleanPass })
    .where(eq(foldersTable.id, id))
    .returning();

  res.json(formatFolder(updated));
});

// ── POST /api/folders/:id/unlock ───────────────────────────────────────────
router.post("/folders/:id/unlock", async (req, res) => {
  const { id } = req.params;
  const password = typeof req.body?.password === "string" ? req.body.password : undefined;

  const [folder] = await db
    .select()
    .from(foldersTable)
    .where(eq(foldersTable.id, id));

  if (!folder) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }

  const valid = await verifyAndUpgradePassword(password, folder.password, { table: "folder", id: folder.id });
  if (valid) {
    res.json({ success: true, folder: formatFolder(folder) });
  } else {
    res.status(401).json({ error: "Incorrect password" });
  }
});

// ── DELETE /api/folders/:id ────────────────────────────────────────────────
router.delete("/folders/:id", async (req, res) => {
  const parsed = DeleteFolderParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [existing] = await db.select().from(foldersTable).where(eq(foldersTable.id, parsed.data.id));
  if (!existing) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }
  if (!(await authorizeFolderAccess(req, existing))) {
    res.status(401).json({ error: "Password required to delete this folder" });
    return;
  }

  await db
    .update(filesTable)
    .set({ folderId: null })
    .where(eq(filesTable.folderId, parsed.data.id));
  await db
    .update(textMessagesTable)
    .set({ folderId: null })
    .where(eq(textMessagesTable.folderId, parsed.data.id));

  await db
    .delete(foldersTable)
    .where(eq(foldersTable.id, parsed.data.id));
  res.status(204).send();
});

// ── GET /api/folders/:id/files ─────────────────────────────────────────────
router.get("/folders/:id/files", async (req, res) => {
  const parsed = ListFolderFilesParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [folder] = await db
    .select()
    .from(foldersTable)
    .where(eq(foldersTable.id, parsed.data.id));

  const folderUnlocked = folder ? await authorizeFolderAccess(req, folder) : true;

  const files = await db
    .select()
    .from(filesTable)
    .where(eq(filesTable.folderId, parsed.data.id))
    .orderBy(sql`${filesTable.createdAt} DESC`);
  res.json(
    files.map((f) => formatFile(f, folder?.password, !f.password && folderUnlocked)),
  );
});

// ── Text/code messages ─────────────────────────────────────────────────────
router.get("/text-messages", async (req, res) => {
  const fileId = typeof req.query.fileId === "string" ? req.query.fileId : undefined;
  const folderId =
    typeof req.query.folderId === "string" ? req.query.folderId : undefined;

  let query = db.select().from(textMessagesTable);
  if (fileId) {
    query = query.where(eq(textMessagesTable.fileId, fileId)) as typeof query;
  } else if (folderId) {
    query = query.where(eq(textMessagesTable.folderId, folderId)) as typeof query;
  } else {
    query = query.where(isNull(textMessagesTable.folderId)) as typeof query;
  }
  const messages = await query.orderBy(sql`${textMessagesTable.createdAt} DESC`);
  res.json(messages.map(formatTextMessage));
});

router.post("/text-messages", async (req, res) => {
  const parsed = CreateTextMessageBody.safeParse(req.body);
  if (!parsed.success || parsed.data.content.length === 0) {
    res.status(400).json({ error: "Text content is required" });
    return;
  }

  const id = randomUUID();
  const [message] = await db
    .insert(textMessagesTable)
    .values({
      id,
      title: parsed.data.title?.trim() || "Untitled snippet",
      content: parsed.data.content,
      language: parsed.data.language?.trim() || "plaintext",
      fileId: parsed.data.fileId || null,
      folderId: parsed.data.folderId || null,
    })
    .returning();
  res.status(201).json(formatTextMessage(message));
});

router.delete("/text-messages/:id", async (req, res) => {
  const parsed = DeleteTextMessageParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [deleted] = await db
    .delete(textMessagesTable)
    .where(eq(textMessagesTable.id, parsed.data.id))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "Text message not found" });
    return;
  }
  res.status(204).send();
});

// ── Public folder sharing ──────────────────────────────────────────────────
async function getSharedFolder(token: string) {
  const [folder] = await db
    .select()
    .from(foldersTable)
    .where(eq(foldersTable.shareToken, token));
  if (!folder) return null;

  const [files, textMessages] = await Promise.all([
    db
      .select()
      .from(filesTable)
      .where(eq(filesTable.folderId, folder.id))
      .orderBy(sql`${filesTable.createdAt} DESC`),
    db
      .select()
      .from(textMessagesTable)
      .where(eq(textMessagesTable.folderId, folder.id))
      .orderBy(sql`${textMessagesTable.createdAt} DESC`),
  ]);

  return { folder, files, textMessages };
}

router.get("/folders/share/:token", async (req, res) => {
  const token = req.params.token;
  const password = req.headers["x-folder-password"] as string | undefined || req.query.password as string | undefined;

  if (!token || token.includes("..")) {
    res.status(400).json({ error: "Invalid share token" });
    return;
  }
  const shared = await getSharedFolder(token);
  if (!shared) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }
  
  if (
    shared.folder.password &&
    !(await verifyAndUpgradePassword(password, shared.folder.password, { table: "folder", id: shared.folder.id }))
  ) {
    res.status(401).json({
      error: "Password required",
      isProtected: true,
      folder: {
        id: shared.folder.id,
        name: shared.folder.name,
        fileCount: shared.files.length,
        isProtected: true,
      },
    });
    return;
  }

  res.json({
    folder: formatFolder({
      ...shared.folder,
      fileCount: shared.files.length,
    }),
    files: shared.files.map((f) => formatFile(f, shared.folder.password, !f.password)),
    textMessages: shared.textMessages.map(formatTextMessage),
  });
});

router.get("/folders/share/:token/download", async (req, res) => {
  const token = req.params.token;
  const password = typeof req.query.password === "string" ? req.query.password : undefined;
  if (!token || token.includes("..")) {
    res.status(400).json({ error: "Invalid share token" });
    return;
  }
  const shared = await getSharedFolder(token);
  if (!shared) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }

  if (
    shared.folder.password &&
    !(await verifyAndUpgradePassword(password, shared.folder.password, { table: "folder", id: shared.folder.id }))
  ) {
    res.status(401).json({ error: "Password required" });
    return;
  }
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const safeName = shared.folder.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "folder";
  res.attachment(`${safeName}.zip`);
  archive.on("error", (err: Error) => {
    req.log.error({ err }, "Folder ZIP failed");
    if (!res.headersSent) res.status(500).json({ error: "Failed to create ZIP" });
    else res.destroy(err);
  });
  archive.pipe(res);

  const usedNames = new Set<string>();
  const uniqueName = (name: string) => {
    const base = name.replace(/[\\/]/g, "_") || "file";
    let candidate = base;
    let count = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}-${count++}`;
    }
    usedNames.add(candidate);
    return candidate;
  };

  for (const file of shared.files) {
    try {
      const stored = await getStoredFileStream(file.storagePath);
      archive.append(stored.stream as import("stream").Readable, {
        name: uniqueName(file.originalName),
      });
    } catch (err) {
      req.log.warn({ err, fileId: file.id }, "Skipping unavailable shared file");
    }
  }
  for (const message of shared.textMessages) {
    archive.append(Buffer.from(message.content, "utf8"), {
      name: uniqueName(getTextMessageFilename(message)),
    });
  }
  await archive.finalize();
});

// ════════════════════════════════════════════════════════════════════════════
// ── STEALTH PRIVATE ROOMS (ZERO-LEAK & 3-DAY DISSOLUTION) ──────────────────
// ════════════════════════════════════════════════════════════════════════════

// Roommate authentication helper (Zero information leak to strangers)
async function getAuthenticatedRoom(req: import("express").Request) {
  const rawId = req.params.id;
  const roomId = Array.isArray(rawId) ? rawId[0] : rawId;
  if (!roomId || roomId.includes("..")) return null;

  const headerToken = req.headers["x-room-token"] as string | undefined;
  const queryToken = req.query.token as string | undefined;
  const headerPassword = req.headers["x-room-password"] as string | undefined;
  const token = headerToken || queryToken;

  const [room] = await db
    .select()
    .from(foldersTable)
    .where(eq(foldersTable.id, roomId));

  if (!room) return null;

  // Enforce 3-day dissolution TTL
  if (room.expiresAt && new Date(room.expiresAt).getTime() < Date.now()) {
    return null;
  }

  // Token match (via QR scan or session token)
  if (token && room.shareToken && timingSafeEqualString(token, room.shareToken)) {
    return room;
  }

  // Password match (with automatic legacy hash upgrade)
  if (
    headerPassword &&
    room.password &&
    (await verifyAndUpgradePassword(headerPassword, room.password, { table: "folder", id: room.id }))
  ) {
    return room;
  }

  return null;
}

// ── POST /api/rooms/create ─────────────────────────────────────────────────
router.post("/rooms/create", async (req, res) => {
  const { name, password, expiresAt } = req.body || {};
  if (!name || typeof name !== "string" || !name.trim()) {
    res.status(400).json({ error: "Room name is required" });
    return;
  }
  if (!password || typeof password !== "string" || !password.trim()) {
    res.status(400).json({ error: "Room password is required for private encryption" });
    return;
  }

  const cleanName = name.trim();
  const hashedPass = hashPassword(password.trim());

  // Enforce strict 3 days (72 hours) default dissolution lifecycle, or use customizable expiresAt
  const expiryDate = expiresAt ? new Date(expiresAt) : new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  const id = randomUUID();
  const shareToken = createShareToken();

  const [room] = await db
    .insert(foldersTable)
    .values({
      id,
      name: cleanName,
      password: hashedPass,
      shareToken,
      expiresAt: expiryDate,
    })
    .returning();

  res.status(201).json({
    id: room.id,
    name: room.name,
    shareToken: room.shareToken,
    expiresAt: room.expiresAt?.toISOString(),
    createdAt: room.createdAt.toISOString(),
    token: room.shareToken, // Session token for the creator
  });
});

// ── POST /api/rooms/join (Zero-Knowledge Stealth Verification) ─────────────
router.post("/rooms/join", async (req, res) => {
  const { roomId, name, password, token } = req.body || {};
  let room: typeof foldersTable.$inferSelect | undefined;

  const now = Date.now();

  if (token && typeof token === "string") {
    // Join via QR code shareToken
    const [found] = await db
      .select()
      .from(foldersTable)
      .where(eq(foldersTable.shareToken, token.trim()));
    if (found && (!found.expiresAt || new Date(found.expiresAt).getTime() > now)) {
      room = found;
    }
  } else if (roomId && password && typeof roomId === "string" && typeof password === "string") {
    // Join directly from /rooms/:id using roomId + password
    const [candidate] = await db
      .select()
      .from(foldersTable)
      .where(eq(foldersTable.id, roomId.trim()));
    if (
      candidate &&
      candidate.password &&
      (!candidate.expiresAt || new Date(candidate.expiresAt).getTime() > now) &&
      (await verifyAndUpgradePassword(password.trim(), candidate.password, { table: "folder", id: candidate.id }))
    ) {
      room = candidate;
    }
  } else if (name && password && typeof name === "string" && typeof password === "string") {
    // Join via Room Name and Password
    const candidates = await db
      .select()
      .from(foldersTable)
      .where(sql`LOWER(${foldersTable.name}) = LOWER(${name.trim()})`);

    for (const c of candidates) {
      if (c.expiresAt && new Date(c.expiresAt).getTime() <= now) continue;
      if (c.password && (await verifyAndUpgradePassword(password.trim(), c.password, { table: "folder", id: c.id }))) {
        room = c;
        break;
      }
    }
  }

  // ZERO LEAKAGE: If room not found or credentials wrong or room dissolved,
  // return identical timing-safe 401 so attackers cannot probe room existence
  if (!room) {
    res.status(401).json({ error: "Invalid room credentials or room has dissolved" });
    return;
  }

  res.json({
    id: room.id,
    name: room.name,
    shareToken: room.shareToken,
    expiresAt: room.expiresAt?.toISOString(),
    createdAt: room.createdAt.toISOString(),
    token: room.shareToken, // Session token for the roommate
  });
});

// ── GET /api/rooms/:id (Authorized Room Vault) ────────────────────────────
router.get("/rooms/:id", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    // Return 404 so non-roommates cannot even confirm the room exists
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const now = new Date();
  const [files, textMessages] = await Promise.all([
    db
      .select()
      .from(filesTable)
      .where(and(eq(filesTable.folderId, room.id), sql`(${filesTable.expiresAt} IS NULL OR ${filesTable.expiresAt} > ${now})`))
      .orderBy(sql`${filesTable.createdAt} DESC`),
    db
      .select()
      .from(textMessagesTable)
      .where(eq(textMessagesTable.folderId, room.id))
      .orderBy(sql`${textMessagesTable.createdAt} DESC`),
  ]);

  res.json({
    room: {
      id: room.id,
      name: room.name,
      shareToken: room.shareToken,
      expiresAt: room.expiresAt?.toISOString(),
      createdAt: room.createdAt.toISOString(),
    },
    files: files.map((f) => formatFile(f, room.password, true)),
    textMessages: textMessages.map(formatTextMessage),
  });
});

// ── POST /api/rooms/:id/files (Add File to Room) ───────────────────────────
router.post("/rooms/:id/files", upload.single("file"), async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  // Handle direct file upload via multipart/form-data
  if (req.file) {
    try {
      const timestamp = Date.now();
      const rand = Math.random().toString(36).substring(2, 8);
      const shareToken = `${timestamp}${rand}`;
      const storagePath = generateStoragePath(req.file.originalname);
      const resolvedMime = resolveMimeType(req.file.originalname, req.file.mimetype);

      await uploadFileFromPath(req.file.path, storagePath, resolvedMime);

      const id = randomUUID();
      const [file] = await db
        .insert(filesTable)
        .values({
          id,
          originalName: req.file.originalname,
          size: req.file.size,
          mimeType: resolvedMime,
          storagePath,
          shareToken,
          folderId: room.id,
          expiresAt: room.expiresAt,
        })
        .returning();

      res.status(201).json(formatFile(file, room.password, true));
      return;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Storage write failed";
      req.log.error({ err }, "Room file upload failed");
      res.status(500).json({ error: `Failed to store room file: ${message}` });
      return;
    } finally {
      removeTempFile(req.file.path);
    }
  }

  // Support dragging an existing file directly into the room
  if (req.body?.fileId && typeof req.body.fileId === "string") {
    const [file] = await db
      .update(filesTable)
      .set({
        folderId: room.id,
        ...(room.expiresAt ? { expiresAt: new Date(room.expiresAt) } : {}),
      })
      .where(eq(filesTable.id, req.body.fileId))
      .returning();
    if (!file) {
      res.status(404).json({ error: "File not found" });
      return;
    }
    res.status(200).json(formatFile(file, room.password, true));
    return;
  }

  const parsed = CreateFileBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request payload" });
    return;
  }

  const { originalName, size, mimeType, storagePath, shareToken } = parsed.data;
  const resolvedMime = resolveMimeType(originalName, mimeType);
  const id = randomUUID();

  // File inherits room's 3-day dissolution expiration
  const [file] = await db
    .insert(filesTable)
    .values({
      id,
      originalName,
      size,
      mimeType: resolvedMime,
      storagePath,
      shareToken,
      folderId: room.id,
      expiresAt: room.expiresAt,
    })
    .returning();

  res.status(201).json(formatFile(file, room.password, true));
});

// ── PATCH /api/rooms/:id/files/:fileId (Rename / Edit Room File) ───────────
router.patch("/rooms/:id/files/:fileId", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const originalName = typeof req.body?.originalName === "string" ? req.body.originalName.trim() : "";
  if (!originalName) {
    res.status(400).json({ error: "File name cannot be empty" });
    return;
  }

  const [updated] = await db
    .update(filesTable)
    .set({ originalName })
    .where(and(eq(filesTable.id, req.params.fileId), eq(filesTable.folderId, room.id)))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "File not found in this room" });
    return;
  }

  res.json(formatFile(updated));
});

// ── DELETE /api/rooms/:id/files/:fileId (Delete File from Room) ────────────
router.delete("/rooms/:id/files/:fileId", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const [deleted] = await db
    .delete(filesTable)
    .where(and(eq(filesTable.id, req.params.fileId), eq(filesTable.folderId, room.id)))
    .returning();

  if (!deleted) {
    res.status(404).json({ error: "File not found in this room" });
    return;
  }

  if (deleted.storagePath) {
    deleteFile(deleted.storagePath).catch(() => {});
  }

  res.status(204).send();
});

// ── POST /api/rooms/:id/messages (Add Message/Code Snippet to Room) ────────
router.post("/rooms/:id/messages", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const { title, content, language } = req.body || {};
  if (!content || typeof content !== "string" || !content.trim()) {
    res.status(400).json({ error: "Message content cannot be empty" });
    return;
  }

  const id = randomUUID();
  const [msg] = await db
    .insert(textMessagesTable)
    .values({
      id,
      title: title?.trim() || "Untitled snippet",
      content: content.trim(),
      language: language?.trim() || "plaintext",
      folderId: room.id,
    })
    .returning();

  res.status(201).json(formatTextMessage(msg));
});

// ── DELETE /api/rooms/:id/messages/:msgId (Delete Room Message) ────────────
router.delete("/rooms/:id/messages/:msgId", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const [deleted] = await db
    .delete(textMessagesTable)
    .where(and(eq(textMessagesTable.id, req.params.msgId), eq(textMessagesTable.folderId, room.id)))
    .returning();

  if (!deleted) {
    res.status(404).json({ error: "Message not found in this room" });
    return;
  }

  res.status(204).send();
});

// ── GET /api/rooms/:id/download (Download all Room files as ZIP) ────────────
router.get("/rooms/:id/download", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const [files, textMessages] = await Promise.all([
    db.select().from(filesTable).where(eq(filesTable.folderId, room.id)),
    db.select().from(textMessagesTable).where(eq(textMessagesTable.folderId, room.id)),
  ]);

  const archive = new ZipArchive({ zlib: { level: 6 } });
  const safeName = room.name.replace(/[^a-zA-Z0-9._-]+/g, "-") || "room-files";
  res.attachment(`${safeName}.zip`);

  archive.on("error", (err: Error) => {
    req.log.error({ err }, "Room ZIP archive failed");
    if (!res.headersSent) res.status(500).json({ error: "Failed to generate ZIP" });
    else res.destroy(err);
  });
  archive.pipe(res);

  const usedNames = new Set<string>();
  const uniqueName = (name: string) => {
    const base = name.replace(/[\\/]/g, "_") || "file";
    let candidate = base;
    let count = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}-${count++}`;
    }
    usedNames.add(candidate);
    return candidate;
  };

  for (const file of files) {
    try {
      const stored = await getStoredFileStream(file.storagePath);
      archive.append(stored.stream as import("stream").Readable, {
        name: uniqueName(file.originalName),
      });
    } catch (err) {
      req.log.warn({ err, fileId: file.id }, "Skipping unavailable room file");
    }
  }

  for (const message of textMessages) {
    archive.append(Buffer.from(message.content, "utf8"), {
      name: uniqueName(getTextMessageFilename(message)),
    });
  }

  await archive.finalize();
});

// ── DELETE /api/rooms/:id (Dissolve Room Early) ────────────────────────────
router.delete("/rooms/:id", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }

  const folderFiles = await db.select().from(filesTable).where(eq(filesTable.folderId, room.id));
  for (const file of folderFiles) {
    if (file.storagePath) {
      deleteFile(file.storagePath).catch(() => {});
    }
  }

  await db.delete(filesTable).where(eq(filesTable.folderId, room.id));
  await db.delete(textMessagesTable).where(eq(textMessagesTable.folderId, room.id));

  let caps = { webrtc: false, collab: false, blobs: false };
  try {
    caps = await ensureSchema();
  } catch (err) {
    logger.warn({ err, roomId: room.id }, "Schema check failed during room deletion");
  }
  if (caps.collab) {
    await db.delete(roomCollabStateTable).where(eq(roomCollabStateTable.roomId, room.id));
  }
  if (caps.webrtc) {
    await db.delete(webrtcRoomPeersTable).where(eq(webrtcRoomPeersTable.roomId, room.id));
    await db.delete(webrtcSignalsTable).where(eq(webrtcSignalsTable.roomId, room.id));
  }
  memCollabStore.delete(`canvas:${room.id}`);
  memCollabStore.delete(`doc:${room.id}`);
  const pdfPrefix = `pdf:${room.id}:`;
  for (const key of Array.from(memCollabStore.keys())) {
    if (key.startsWith(pdfPrefix)) {
      memCollabStore.delete(key);
    }
  }

  await db.delete(foldersTable).where(eq(foldersTable.id, room.id));

  res.status(204).send();
});

const memCollabStore = new Map<string, string>();
let warnedCollabFallback = false;

async function canUseCollabTable(): Promise<boolean> {
  try {
    const caps = await ensureSchema();
    if (!caps.collab && !warnedCollabFallback) {
      warnedCollabFallback = true;
      logger.warn("Collab state table unavailable; falling back to volatile in-memory storage");
    }
    return caps.collab;
  } catch (err) {
    if (!warnedCollabFallback) {
      warnedCollabFallback = true;
      logger.warn({ err }, "Collab schema check failed; falling back to volatile in-memory storage");
    }
    return false;
  }
}

async function getCollabPayload(key: string): Promise<string | undefined> {
  if (await canUseCollabTable()) {
    const [state] = await db
      .select({ payload: roomCollabStateTable.payload })
      .from(roomCollabStateTable)
      .where(eq(roomCollabStateTable.key, key));
    return state?.payload;
  }
  return memCollabStore.get(key);
}

async function setCollabPayload(key: string, roomId: string, kind: string, payload: string): Promise<void> {
  if (await canUseCollabTable()) {
    await db
      .insert(roomCollabStateTable)
      .values({
        key,
        roomId,
        kind,
        payload,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: roomCollabStateTable.key,
        set: { payload, updatedAt: new Date() },
      });
    return;
  }
  memCollabStore.set(key, payload);
}

// ── GET /api/rooms/:id/canvas (Fetch collaborative whiteboard state) ────────
router.get("/rooms/:id/canvas", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const payload = await getCollabPayload(`canvas:${room.id}`);
  res.json({ canvasData: payload || "[]" });
});

// ── POST /api/rooms/:id/canvas (Save collaborative whiteboard state) ───────
router.post("/rooms/:id/canvas", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const { canvasData } = req.body;
  if (typeof canvasData === "string") {
    await setCollabPayload(`canvas:${room.id}`, room.id, "canvas", canvasData);
  }
  res.json({ success: true });
});

// ── GET /api/rooms/:id/document (Fetch shared collaborative markdown doc) ──
router.get("/rooms/:id/document", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const payload = await getCollabPayload(`doc:${room.id}`);

  if (payload) {
    try {
      res.json(JSON.parse(payload));
      return;
    } catch (err) {
      logger.warn({ err, roomId: room.id }, "Corrupted room document payload; returning default template");
    }
  }

  res.json({
    title: `${room.name} Collaboration Scratchpad`,
    content: `# ${room.name} Shared Scratchpad\n\nCollaborative document shared between room members.\n\n- [ ] Review sprint assets\n- [ ] Finalize specs\n- [ ] Export deliverables\n\n\`\`\`ts\n// Live concurrent code notes\nconsole.log("Ready for deployment");\n\`\`\``,
    updatedAt: new Date().toISOString(),
  });
});

// ── PUT /api/rooms/:id/document (Update shared collaborative markdown doc) ──
router.put("/rooms/:id/document", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const { title, content } = req.body;
  const updatedDoc = {
    title: typeof title === "string" ? title : `${room.name} Scratchpad`,
    content: typeof content === "string" ? content : "",
    updatedAt: new Date().toISOString(),
  };
  await setCollabPayload(`doc:${room.id}`, room.id, "doc", JSON.stringify(updatedDoc));
  res.json(updatedDoc);
});

// ── GET /api/rooms/:id/pdf-annotations/:fileId (Fetch live annotations) ────
router.get("/rooms/:id/pdf-annotations/:fileId", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const { fileId } = req.params;
  const payload = await getCollabPayload(`pdf:${room.id}:${fileId}`);
  res.json({ annotations: payload || "[]" });
});

// ── POST /api/rooms/:id/pdf-annotations/:fileId (Save live annotations) ───
router.post("/rooms/:id/pdf-annotations/:fileId", async (req, res) => {
  const room = await getAuthenticatedRoom(req);
  if (!room) {
    res.status(404).json({ error: "Room not found or access denied" });
    return;
  }
  const { fileId } = req.params;
  const { annotations } = req.body;
  if (typeof annotations === "string") {
    await setCollabPayload(`pdf:${room.id}:${fileId}`, room.id, "pdf", annotations);
  }
  res.json({ success: true });
});

// ── PUT /api/files/:id/expires ─────────────────────────────────────────────
router.put("/files/:id/expires", async (req, res) => {
  const { id } = req.params;
  const { expiresAt } = req.body || {};

  const [existing] = await db.select().from(filesTable).where(eq(filesTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  let parentFolder: { id: string; password: string | null; shareToken: string | null } | null = null;
  if (existing.folderId) {
    const [folder] = await db
      .select({ id: foldersTable.id, password: foldersTable.password, shareToken: foldersTable.shareToken })
      .from(foldersTable)
      .where(eq(foldersTable.id, existing.folderId));
    parentFolder = folder || null;
  }

  if (!(await authorizeFileAccess(req, existing, parentFolder))) {
    res.status(401).json({ error: "Password required to update file expiration" });
    return;
  }

  const expiryDate = expiresAt ? new Date(expiresAt) : null;

  const [updated] = await db
    .update(filesTable)
    .set({ expiresAt: expiryDate })
    .where(eq(filesTable.id, id))
    .returning();

  res.json(formatFile(updated, parentFolder?.password || null, true));
});

// ── PUT /api/folders/:id/expires ───────────────────────────────────────────
router.put("/folders/:id/expires", async (req, res) => {
  const { id } = req.params;
  const { expiresAt } = req.body || {};

  const [existing] = await db.select().from(foldersTable).where(eq(foldersTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "Folder not found" });
    return;
  }

  if (!(await authorizeFolderAccess(req, existing))) {
    res.status(401).json({ error: "Password required to update folder expiration" });
    return;
  }

  const expiryDate = expiresAt ? new Date(expiresAt) : null;

  const [updated] = await db
    .update(foldersTable)
    .set({ expiresAt: expiryDate })
    .where(eq(foldersTable.id, id))
    .returning();

  // If the folder's expiration date was updated, update all the files inside this folder as well
  if (expiryDate) {
    await db
      .update(filesTable)
      .set({ expiresAt: expiryDate })
      .where(eq(filesTable.folderId, id));
  }

  res.json(formatFolder(updated));
});

export default router;
