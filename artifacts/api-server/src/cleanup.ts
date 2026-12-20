import { db, ensureSchema } from "@workspace/db";
import {
  filesTable,
  foldersTable,
  textMessagesTable,
  roomCollabStateTable,
  webrtcSessionsTable,
  webrtcRoomPeersTable,
  webrtcSignalsTable,
} from "@workspace/db/schema";
import { lt, eq, and } from "drizzle-orm";
import { deleteFile as deleteStorageFile } from "./lib/fileStorage";

export async function cleanupExpiredFilesAndFolders() {
  const now = new Date();
  let caps = { webrtc: false, collab: false, blobs: false };
  try {
    caps = await ensureSchema();
  } catch (err) {
    console.warn("Cleanup schema check warning:", err);
  }

  // Cleanup expired files (except starred)
  try {
    const expiredFiles = await db
      .select()
      .from(filesTable)
      .where(and(lt(filesTable.expiresAt, now), eq(filesTable.isStarred, false)));

    for (const file of expiredFiles) {
      if (file.storagePath) {
        await deleteStorageFile(file.storagePath).catch(() => {});
      }
      await db.delete(filesTable).where(eq(filesTable.id, file.id));
    }
  } catch (err) {
    console.error("Cleanup expired files error:", err);
  }

  // Cleanup expired folders / Private rooms and their related state
  try {
    const expiredFolders = await db
      .select()
      .from(foldersTable)
      .where(lt(foldersTable.expiresAt, now));

    for (const folder of expiredFolders) {
      const folderFiles = await db
        .select()
        .from(filesTable)
        .where(eq(filesTable.folderId, folder.id));
      for (const file of folderFiles) {
        if (file.storagePath) {
          await deleteStorageFile(file.storagePath).catch(() => {});
        }
      }
      await db.delete(filesTable).where(eq(filesTable.folderId, folder.id));
      await db.delete(textMessagesTable).where(eq(textMessagesTable.folderId, folder.id));
      if (caps.collab) {
        await db.delete(roomCollabStateTable).where(eq(roomCollabStateTable.roomId, folder.id));
      }
      if (caps.webrtc) {
        await db.delete(webrtcRoomPeersTable).where(eq(webrtcRoomPeersTable.roomId, folder.id));
        await db.delete(webrtcSignalsTable).where(eq(webrtcSignalsTable.roomId, folder.id));
      }
      await db.delete(foldersTable).where(eq(foldersTable.id, folder.id));
    }
  } catch (err) {
    console.error("Cleanup expired folders error:", err);
  }

  // Cleanup stale ephemeral WebRTC sessions, peers, and queued signals
  if (caps.webrtc) {
    try {
      const staleSessionCutoff = new Date(Date.now() - 15 * 60 * 1000);
      const stalePeerCutoff = new Date(Date.now() - 2 * 60 * 1000);
      await db.delete(webrtcSessionsTable).where(lt(webrtcSessionsTable.createdAt, staleSessionCutoff));
      await db.delete(webrtcRoomPeersTable).where(lt(webrtcRoomPeersTable.lastSeen, stalePeerCutoff));
      await db.delete(webrtcSignalsTable).where(lt(webrtcSignalsTable.createdAt, stalePeerCutoff));
    } catch (err) {
      console.error("Cleanup stale webrtc records error:", err);
    }
  }
}
