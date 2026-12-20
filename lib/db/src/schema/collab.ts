import { pgTable, text, integer, timestamp, customType } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const roomCollabStateTable = pgTable("room_collab_state", {
  key: text("key").primaryKey(),
  roomId: text("room_id").notNull(),
  kind: text("kind").notNull(),
  payload: text("payload").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const fileBlobsTable = pgTable("file_blobs", {
  storagePath: text("storage_path").primaryKey(),
  contentType: text("content_type").notNull().default("application/octet-stream"),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
