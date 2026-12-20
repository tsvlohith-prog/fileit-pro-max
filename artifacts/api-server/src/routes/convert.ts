import { Router } from "express";
import { filesTable } from "@workspace/db/schema";
import { db } from "@workspace/db";
import { eq } from "drizzle-orm";

export const convertRouter = Router();

convertRouter.post("/files/:id/convert", async (req, res) => {
  const { id } = req.params;
  const { format } = req.body || {};

  if (!format || typeof format !== "string") {
    res.status(400).json({ error: "Target format is required" });
    return;
  }

  const [sourceFile] = await db
    .select({ id: filesTable.id })
    .from(filesTable)
    .where(eq(filesTable.id, id));

  if (!sourceFile) {
    res.status(404).json({ error: "File not found" });
    return;
  }

  res.status(501).json({
    error: "Server-side file conversion is unavailable. Please use the built-in browser converter in Fileit.",
    code: "SERVER_CONVERSION_UNAVAILABLE",
    supportedVia: "browser",
  });
});
