import { pgTable, text, serial, timestamp, jsonb, primaryKey } from "drizzle-orm/pg-core";

export const webrtcSessionsTable = pgTable("webrtc_sessions", {
  code: text("code").primaryKey(),
  offer: jsonb("offer"),
  answer: jsonb("answer"),
  initiatorCandidates: jsonb("initiator_candidates").$type<any[]>().notNull().default([]),
  receiverCandidates: jsonb("receiver_candidates").$type<any[]>().notNull().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const webrtcRoomPeersTable = pgTable(
  "webrtc_room_peers",
  {
    roomId: text("room_id").notNull(),
    peerId: text("peer_id").notNull(),
    peerName: text("peer_name").notNull(),
    deviceType: text("device_type").notNull().default("desktop"),
    lastSeen: timestamp("last_seen").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.peerId] })],
);

export const webrtcSignalsTable = pgTable("webrtc_signals", {
  id: serial("id").primaryKey(),
  roomId: text("room_id").notNull(),
  fromPeerId: text("from_peer_id").notNull(),
  toPeerId: text("to_peer_id").notNull(),
  type: text("type").notNull(),
  payload: jsonb("payload").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
