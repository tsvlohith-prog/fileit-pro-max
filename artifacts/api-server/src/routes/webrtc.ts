import { Router } from "express";
import { db, pool, ensureSchema } from "@workspace/db";
import {
  webrtcSessionsTable,
  webrtcRoomPeersTable,
  webrtcSignalsTable,
} from "@workspace/db/schema";
import { eq, and, ne, lt, gt } from "drizzle-orm";
import { logger } from "../lib/logger";

const router = Router();

const SESSION_TTL_MS = 5 * 60 * 1000;
const PEER_TTL_MS = 25 * 1000;
const SIGNAL_TTL_MS = 2 * 60 * 1000;

interface MemSession {
  code: string;
  offer: any | null;
  answer: any | null;
  initiatorCandidates: any[];
  receiverCandidates: any[];
  createdAt: number;
}
interface MemRoomPeer {
  peerId: string;
  peerName: string;
  deviceType: "desktop" | "mobile" | "tablet";
  lastSeen: number;
}
interface MemSignal {
  fromPeerId: string;
  toPeerId: string;
  type: "offer" | "answer" | "candidate";
  payload: any;
  timestamp: number;
}

const memSessions = new Map<string, MemSession>();
const memRoomPeers = new Map<string, Map<string, MemRoomPeer>>();
const memSignals = new Map<string, MemSignal[]>();
let warnedWebrtcFallback = false;

async function useDbWebrtc(): Promise<boolean> {
  try {
    const caps = await ensureSchema();
    if (!caps.webrtc && !warnedWebrtcFallback) {
      warnedWebrtcFallback = true;
      logger.warn("WebRTC signaling tables unavailable; falling back to volatile in-memory storage");
    }
    return caps.webrtc;
  } catch (err) {
    if (!warnedWebrtcFallback) {
      warnedWebrtcFallback = true;
      logger.warn({ err }, "WebRTC schema check failed; falling back to volatile in-memory storage");
    }
    return false;
  }
}

function pruneMemSessions() {
  const now = Date.now();
  for (const [k, v] of memSessions.entries()) {
    if (now - v.createdAt > SESSION_TTL_MS) memSessions.delete(k);
  }
}

function pruneMemRoomPeers(roomId: string) {
  const peers = memRoomPeers.get(roomId);
  if (!peers) return;
  const now = Date.now();
  for (const [pid, p] of peers.entries()) {
    if (now - p.lastSeen > PEER_TTL_MS) {
      peers.delete(pid);
      memSignals.delete(pid);
    }
  }
  if (peers.size === 0) memRoomPeers.delete(roomId);
}

// ── Speedtest download dummy chunk (2MB) ───────────────────────────────────
router.get("/webrtc/speedtest", (_req, res) => {
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", "2097152"); // 2MB
  const chunk = "0".repeat(65536); // 64KB chunk
  for (let i = 0; i < 32; i++) {
    res.write(chunk);
  }
  res.end();
});

function generateCode(): string {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += Math.floor(Math.random() * 10).toString();
  }
  return code;
}

// ── Create a signaling session (Initiator) ──────────────────────────────────
router.post("/webrtc/session", async (_req, res) => {
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    await db.delete(webrtcSessionsTable).where(lt(webrtcSessionsTable.createdAt, cutoff)).catch(() => {});

    for (let attempt = 0; attempt < 10; attempt++) {
      const code = generateCode();
      try {
        await db.insert(webrtcSessionsTable).values({
          code,
          offer: null,
          answer: null,
          initiatorCandidates: [],
          receiverCandidates: [],
        });
        res.json({ code });
        return;
      } catch (err: any) {
        if (err?.code === "23505") continue;
        throw err;
      }
    }
    res.status(500).json({ error: "Could not allocate signaling session code" });
    return;
  }

  pruneMemSessions();
  let code = generateCode();
  while (memSessions.has(code)) code = generateCode();
  memSessions.set(code, {
    code,
    offer: null,
    answer: null,
    initiatorCandidates: [],
    receiverCandidates: [],
    createdAt: Date.now(),
  });
  res.json({ code });
});

// ── Check if session exists (Receiver) ──────────────────────────────────────
router.get("/webrtc/session/:code", async (req, res) => {
  const { code } = req.params;
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [session] = await db
      .select()
      .from(webrtcSessionsTable)
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)));
    if (!session) {
      res.status(404).json({ error: "Session not found or expired" });
      return;
    }
    res.json({ code: session.code, hasOffer: Boolean(session.offer) });
    return;
  }

  pruneMemSessions();
  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found or expired" });
    return;
  }
  res.json({ code: session.code, hasOffer: Boolean(session.offer) });
});

// ── Upload Offer (Initiator) ────────────────────────────────────────────────
router.post("/webrtc/session/:code/offer", async (req, res) => {
  const { code } = req.params;
  const { offer } = req.body;
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [updated] = await db
      .update(webrtcSessionsTable)
      .set({ offer })
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)))
      .returning({ code: webrtcSessionsTable.code });
    if (!updated) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.status(204).send();
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  session.offer = offer;
  res.status(204).send();
});

// ── Get Offer (Receiver) ───────────────────────────────────────────────────
router.get("/webrtc/session/:code/offer", async (req, res) => {
  const { code } = req.params;
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [session] = await db
      .select()
      .from(webrtcSessionsTable)
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)));
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (!session.offer) {
      res.status(202).json({ status: "waiting_for_offer" });
      return;
    }
    res.json({ offer: session.offer });
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  if (!session.offer) {
    res.status(202).json({ status: "waiting_for_offer" });
    return;
  }
  res.json({ offer: session.offer });
});

// ── Upload Answer (Receiver) ────────────────────────────────────────────────
router.post("/webrtc/session/:code/answer", async (req, res) => {
  const { code } = req.params;
  const { answer } = req.body;
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [updated] = await db
      .update(webrtcSessionsTable)
      .set({ answer })
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)))
      .returning({ code: webrtcSessionsTable.code });
    if (!updated) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.status(204).send();
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  session.answer = answer;
  res.status(204).send();
});

// ── Get Answer (Initiator) ──────────────────────────────────────────────────
router.get("/webrtc/session/:code/answer", async (req, res) => {
  const { code } = req.params;
  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [session] = await db
      .select()
      .from(webrtcSessionsTable)
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)));
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    if (!session.answer) {
      res.status(202).json({ status: "waiting_for_answer" });
      return;
    }
    res.json({ answer: session.answer });
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  if (!session.answer) {
    res.status(202).json({ status: "waiting_for_answer" });
    return;
  }
  res.json({ answer: session.answer });
});

// ── Upload ICE Candidates ───────────────────────────────────────────────────
router.post("/webrtc/session/:code/candidates/:peerType", async (req, res) => {
  const { code, peerType } = req.params;
  const { candidate } = req.body;

  if (peerType !== "initiator" && peerType !== "receiver") {
    res.status(400).json({ error: "Invalid peer type" });
    return;
  }

  if (await useDbWebrtc()) {
    const col = peerType === "initiator" ? "initiator_candidates" : "receiver_candidates";
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);

    const result = await pool.query(
      `UPDATE webrtc_sessions
       SET ${col} = COALESCE(${col}, '[]'::jsonb) || jsonb_build_array($1::jsonb)
       WHERE code = $2 AND created_at > $3
       RETURNING code`,
      [JSON.stringify(candidate ?? null), code, cutoff],
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    res.status(204).send();
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  if (peerType === "initiator") session.initiatorCandidates.push(candidate);
  else session.receiverCandidates.push(candidate);
  res.status(204).send();
});

// ── Get ICE Candidates ──────────────────────────────────────────────────────
router.get("/webrtc/session/:code/candidates/:peerType", async (req, res) => {
  const { code, peerType } = req.params;
  if (peerType !== "initiator" && peerType !== "receiver") {
    res.status(400).json({ error: "Invalid peer type" });
    return;
  }

  if (await useDbWebrtc()) {
    const cutoff = new Date(Date.now() - SESSION_TTL_MS);
    const [session] = await db
      .select()
      .from(webrtcSessionsTable)
      .where(and(eq(webrtcSessionsTable.code, code), gt(webrtcSessionsTable.createdAt, cutoff)));
    if (!session) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    const candidates =
      peerType === "initiator"
        ? session.initiatorCandidates || []
        : session.receiverCandidates || [];
    res.json({ candidates });
    return;
  }

  const session = memSessions.get(code);
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json({
    candidates:
      peerType === "initiator" ? session.initiatorCandidates : session.receiverCandidates,
  });
});

// ── Delete Session ─────────────────────────────────────────────────────────
router.delete("/webrtc/session/:code", async (req, res) => {
  const { code } = req.params;
  if (await useDbWebrtc()) {
    const deleted = await db
      .delete(webrtcSessionsTable)
      .where(eq(webrtcSessionsTable.code, code))
      .returning({ code: webrtcSessionsTable.code });
    res.status(deleted.length > 0 ? 204 : 404).send();
    return;
  }
  res.status(memSessions.delete(code) ? 204 : 404).send();
});

// ── Multi-Peer Room Mesh Signaling ──────────────────────────────────────────

async function pruneStaleRoomPeers(roomId: string) {
  const peerCutoff = new Date(Date.now() - PEER_TTL_MS);
  const signalCutoff = new Date(Date.now() - SIGNAL_TTL_MS);
  await db
    .delete(webrtcRoomPeersTable)
    .where(and(eq(webrtcRoomPeersTable.roomId, roomId), lt(webrtcRoomPeersTable.lastSeen, peerCutoff)))
    .catch(() => {});
  await db
    .delete(webrtcSignalsTable)
    .where(and(eq(webrtcSignalsTable.roomId, roomId), lt(webrtcSignalsTable.createdAt, signalCutoff)))
    .catch(() => {});
}

// Join or register in a room mesh
router.post("/webrtc/rooms/:roomId/join", async (req, res) => {
  const { roomId } = req.params;
  const { peerId, peerName, deviceType } = req.body;

  if (!peerId) {
    res.status(400).json({ error: "peerId is required" });
    return;
  }

  if (await useDbWebrtc()) {
    await pruneStaleRoomPeers(roomId);
    const now = new Date();
    await db
      .insert(webrtcRoomPeersTable)
      .values({
        roomId,
        peerId,
        peerName: peerName || "Anonymous Device",
        deviceType: deviceType || "desktop",
        lastSeen: now,
      })
      .onConflictDoUpdate({
        target: [webrtcRoomPeersTable.roomId, webrtcRoomPeersTable.peerId],
        set: {
          peerName: peerName || "Anonymous Device",
          deviceType: deviceType || "desktop",
          lastSeen: now,
        },
      });

    const activePeers = await db
      .select()
      .from(webrtcRoomPeersTable)
      .where(and(eq(webrtcRoomPeersTable.roomId, roomId), ne(webrtcRoomPeersTable.peerId, peerId)));

    res.json({
      success: true,
      peers: activePeers.map((p) => ({
        peerId: p.peerId,
        peerName: p.peerName,
        deviceType: p.deviceType as "desktop" | "mobile" | "tablet",
        lastSeen: p.lastSeen.getTime(),
      })),
    });
    return;
  }

  pruneMemRoomPeers(roomId);
  if (!memRoomPeers.has(roomId)) memRoomPeers.set(roomId, new Map());
  const peers = memRoomPeers.get(roomId)!;
  peers.set(peerId, {
    peerId,
    peerName: peerName || "Anonymous Device",
    deviceType: deviceType || "desktop",
    lastSeen: Date.now(),
  });
  res.json({
    success: true,
    peers: Array.from(peers.values()).filter((p) => p.peerId !== peerId),
  });
});

// Heartbeat & peer list update
router.post("/webrtc/rooms/:roomId/heartbeat", async (req, res) => {
  const { roomId } = req.params;
  const { peerId, peerName, deviceType } = req.body;

  if (!peerId) {
    res.status(400).json({ error: "peerId is required" });
    return;
  }

  if (await useDbWebrtc()) {
    await pruneStaleRoomPeers(roomId);
    const now = new Date();
    const [existing] = await db
      .select()
      .from(webrtcRoomPeersTable)
      .where(and(eq(webrtcRoomPeersTable.roomId, roomId), eq(webrtcRoomPeersTable.peerId, peerId)));

    await db
      .insert(webrtcRoomPeersTable)
      .values({
        roomId,
        peerId,
        peerName: peerName || existing?.peerName || "Anonymous Device",
        deviceType: deviceType || existing?.deviceType || "desktop",
        lastSeen: now,
      })
      .onConflictDoUpdate({
        target: [webrtcRoomPeersTable.roomId, webrtcRoomPeersTable.peerId],
        set: {
          peerName: peerName || existing?.peerName || "Anonymous Device",
          deviceType: deviceType || existing?.deviceType || "desktop",
          lastSeen: now,
        },
      });

    const activePeers = await db
      .select()
      .from(webrtcRoomPeersTable)
      .where(and(eq(webrtcRoomPeersTable.roomId, roomId), ne(webrtcRoomPeersTable.peerId, peerId)));

    res.json({
      peers: activePeers.map((p) => ({
        peerId: p.peerId,
        peerName: p.peerName,
        deviceType: p.deviceType as "desktop" | "mobile" | "tablet",
        lastSeen: p.lastSeen.getTime(),
      })),
    });
    return;
  }

  pruneMemRoomPeers(roomId);
  if (!memRoomPeers.has(roomId)) memRoomPeers.set(roomId, new Map());
  const peers = memRoomPeers.get(roomId)!;
  const existing = peers.get(peerId);
  peers.set(peerId, {
    peerId,
    peerName: peerName || existing?.peerName || "Anonymous Device",
    deviceType: deviceType || existing?.deviceType || "desktop",
    lastSeen: Date.now(),
  });
  res.json({
    peers: Array.from(peers.values()).filter((p) => p.peerId !== peerId),
  });
});

// Send a signaling message to a target peer
router.post("/webrtc/rooms/:roomId/signal", async (req, res) => {
  const { roomId } = req.params;
  const { fromPeerId, toPeerId, type, payload } = req.body;

  if (!fromPeerId || !toPeerId || !type || !payload) {
    res.status(400).json({ error: "fromPeerId, toPeerId, type, and payload are required" });
    return;
  }

  if (await useDbWebrtc()) {
    const peerCutoff = new Date(Date.now() - PEER_TTL_MS);
    const [target] = await db
      .select({ peerId: webrtcRoomPeersTable.peerId })
      .from(webrtcRoomPeersTable)
      .where(
        and(
          eq(webrtcRoomPeersTable.roomId, roomId),
          eq(webrtcRoomPeersTable.peerId, toPeerId),
          gt(webrtcRoomPeersTable.lastSeen, peerCutoff),
        ),
      );

    if (!target) {
      res.status(404).json({ error: "Target peer not in room" });
      return;
    }

    await db.insert(webrtcSignalsTable).values({
      roomId,
      fromPeerId,
      toPeerId,
      type,
      payload,
    });
    res.status(204).send();
    return;
  }

  pruneMemRoomPeers(roomId);
  const peers = memRoomPeers.get(roomId);
  if (!peers || !peers.has(toPeerId)) {
    res.status(404).json({ error: "Target peer not in room" });
    return;
  }
  if (!memSignals.has(toPeerId)) memSignals.set(toPeerId, []);
  memSignals.get(toPeerId)!.push({
    fromPeerId,
    toPeerId,
    type,
    payload,
    timestamp: Date.now(),
  });
  res.status(204).send();
});

// Poll & atomically drain queued signals for a peer
router.get("/webrtc/rooms/:roomId/signals/:peerId", async (req, res) => {
  const { roomId, peerId } = req.params;

  if (await useDbWebrtc()) {
    const signals = await db
      .delete(webrtcSignalsTable)
      .where(and(eq(webrtcSignalsTable.roomId, roomId), eq(webrtcSignalsTable.toPeerId, peerId)))
      .returning();

    signals.sort((a, b) => a.id - b.id);

    res.json({
      signals: signals.map((s) => ({
        fromPeerId: s.fromPeerId,
        toPeerId: s.toPeerId,
        type: s.type,
        payload: s.payload,
        timestamp: s.createdAt.getTime(),
      })),
    });
    return;
  }

  const signals = memSignals.get(peerId) || [];
  memSignals.set(peerId, []);
  res.json({ signals });
});

// Leave a room mesh
router.post("/webrtc/rooms/:roomId/leave", async (req, res) => {
  const { roomId } = req.params;
  const { peerId } = req.body;

  if (await useDbWebrtc()) {
    if (peerId) {
      await db
        .delete(webrtcRoomPeersTable)
        .where(and(eq(webrtcRoomPeersTable.roomId, roomId), eq(webrtcRoomPeersTable.peerId, peerId)))
        .catch(() => {});
      await db
        .delete(webrtcSignalsTable)
        .where(and(eq(webrtcSignalsTable.roomId, roomId), eq(webrtcSignalsTable.toPeerId, peerId)))
        .catch(() => {});
    }
    res.status(204).send();
    return;
  }

  if (memRoomPeers.has(roomId)) memRoomPeers.get(roomId)!.delete(peerId);
  memSignals.delete(peerId);
  res.status(204).send();
});

export default router;
