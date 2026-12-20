import { Router } from "express";
import { ensureSchema } from "@workspace/db";
import { cleanupExpiredFilesAndFolders } from "../cleanup";

import { timingSafeEqualString } from "../lib/passwords";

const router = Router();

router.get("/cron/cleanup", async (req, res) => {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret) {
    req.log.warn("Cron cleanup blocked: CRON_SECRET is not configured");
    res.status(503).json({ error: "Cleanup endpoint is disabled until CRON_SECRET is configured" });
    return;
  }

  const authHeader = req.headers.authorization;
  if (!timingSafeEqualString(authHeader, `Bearer ${cronSecret}`)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  try {
    await ensureSchema();
    await cleanupExpiredFilesAndFolders();
    res.json({ status: "ok", cleanedAt: new Date().toISOString() });
  } catch (err) {
    req.log.error({ err }, "Cron cleanup failed");
    res.status(500).json({ error: "Cleanup failed" });
  }
});

export default router;
