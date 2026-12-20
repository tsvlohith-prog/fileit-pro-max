import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.ts";

const { Pool } = pg;

export interface SchemaCapabilities {
  webrtc: boolean;
  collab: boolean;
  blobs: boolean;
}

declare global {
  var _postgresPool: pg.Pool | undefined;
  var _schemaEnsurePromise: Promise<SchemaCapabilities> | undefined;
  var _schemaCapabilities: SchemaCapabilities | undefined;
}

function resolveSqlHost(rawHost?: string): string | undefined {
  if (!rawHost) return undefined;
  if (rawHost.startsWith("/")) {
    if (fs.existsSync(rawHost)) return rawHost;
    const base = path.basename(rawHost);
    if (fs.existsSync(`/cloudsql/${base}`)) return `/cloudsql/${base}`;
    if (fs.existsSync(`/app/cloudsql/${base}`)) return `/app/cloudsql/${base}`;
  }
  return rawHost;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.SQL_HOST || process.env.DATABASE_URL);
}

function shouldUseSsl(connectionString: string): boolean {
  if (connectionString.includes("sslmode=disable")) return false;
  if (connectionString.includes("sslmode=require") || connectionString.includes("sslmode=verify")) return true;
  if (connectionString.includes("localhost") || connectionString.includes("127.0.0.1")) return false;
  return true;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const resolvedHost = resolveSqlHost(process.env.SQL_HOST);
    const maxConnections = process.env.VERCEL ? 5 : 10;

    if (resolvedHost) {
      global._postgresPool = new Pool({
        host: resolvedHost,
        user: process.env.SQL_USER,
        password: process.env.SQL_PASSWORD,
        database: process.env.SQL_DB_NAME,
        max: maxConnections,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 15000,
      });
    } else if (process.env.DATABASE_URL) {
      const connStr = process.env.DATABASE_URL;
      global._postgresPool = new Pool({
        connectionString: connStr,
        ssl: shouldUseSsl(connStr) ? { rejectUnauthorized: false } : undefined,
        max: maxConnections,
        idleTimeoutMillis: 10000,
        connectionTimeoutMillis: 15000,
      });
    } else {
      global._postgresPool = new Pool({
        connectionString: "postgres://dummy:dummy@localhost:5432/dummy",
        connectionTimeoutMillis: 3000,
      });
    }

    global._postgresPool.on("error", (err) => {
      console.error("Unexpected error on idle SQL pool client:", err);
    });
  }
  return global._postgresPool;
};

export const pool = createPool();
export const db = drizzle(pool, { schema });

const BOOTSTRAP_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS files (
    id text PRIMARY KEY,
    original_name text NOT NULL,
    size integer NOT NULL,
    mime_type text NOT NULL,
    share_token text NOT NULL UNIQUE,
    storage_path text NOT NULL,
    folder_id text,
    download_count integer NOT NULL DEFAULT 0,
    is_starred boolean NOT NULL DEFAULT false,
    expires_at timestamp,
    password text,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS folders (
    id text PRIMARY KEY,
    name text NOT NULL,
    share_token text UNIQUE,
    password text,
    expires_at timestamp,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS text_messages (
    id text PRIMARY KEY,
    title text NOT NULL DEFAULT 'Untitled snippet',
    content text NOT NULL,
    language text NOT NULL DEFAULT 'plaintext',
    file_id text,
    folder_id text,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id serial PRIMARY KEY,
    uid text NOT NULL UNIQUE,
    email text NOT NULL,
    created_at timestamp DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS webrtc_sessions (
    code text PRIMARY KEY,
    offer jsonb,
    answer jsonb,
    initiator_candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
    receiver_candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS webrtc_room_peers (
    room_id text NOT NULL,
    peer_id text NOT NULL,
    peer_name text NOT NULL,
    device_type text NOT NULL DEFAULT 'desktop',
    last_seen timestamp NOT NULL DEFAULT now(),
    PRIMARY KEY (room_id, peer_id)
  )`,
  `CREATE TABLE IF NOT EXISTS webrtc_signals (
    id serial PRIMARY KEY,
    room_id text NOT NULL,
    from_peer_id text NOT NULL,
    to_peer_id text NOT NULL,
    type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_webrtc_signals_lookup ON webrtc_signals (room_id, to_peer_id, id)`,
  `CREATE TABLE IF NOT EXISTS room_collab_state (
    key text PRIMARY KEY,
    room_id text NOT NULL,
    kind text NOT NULL,
    payload text NOT NULL,
    updated_at timestamp NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_room_collab_room_id ON room_collab_state (room_id)`,
  `CREATE TABLE IF NOT EXISTS file_blobs (
    storage_path text PRIMARY KEY,
    content_type text NOT NULL DEFAULT 'application/octet-stream',
    size integer NOT NULL,
    data bytea NOT NULL,
    created_at timestamp NOT NULL DEFAULT now()
  )`,
];

export function getSchemaCapabilities(): SchemaCapabilities {
  return (
    global._schemaCapabilities || {
      webrtc: false,
      collab: false,
      blobs: false,
    }
  );
}

export async function ensureSchema(): Promise<SchemaCapabilities> {
  if (global._schemaCapabilities) return global._schemaCapabilities;
  if (!isDatabaseConfigured()) {
    const empty = { webrtc: false, collab: false, blobs: false };
    global._schemaCapabilities = empty;
    return empty;
  }

  if (!global._schemaEnsurePromise) {
    global._schemaEnsurePromise = (async () => {
      try {
        for (const stmt of BOOTSTRAP_STATEMENTS) {
          try {
            await pool.query(stmt);
          } catch (err: any) {
            // Restricted roles (e.g. Cloud Run SQL_USER) may lack CREATE privilege on schema public;
            // fall back cleanly after inspecting which tables already exist.
            if (err?.code === "42501") break;
          }
        }

        const check = await pool.query(`
          SELECT
            (to_regclass('public.webrtc_sessions') IS NOT NULL
              AND to_regclass('public.webrtc_room_peers') IS NOT NULL
              AND to_regclass('public.webrtc_signals') IS NOT NULL) AS webrtc,
            (to_regclass('public.room_collab_state') IS NOT NULL) AS collab,
            (to_regclass('public.file_blobs') IS NOT NULL) AS blobs
        `);
        const row = check.rows[0] || {};
        const caps: SchemaCapabilities = {
          webrtc: Boolean(row.webrtc),
          collab: Boolean(row.collab),
          blobs: Boolean(row.blobs),
        };
        global._schemaCapabilities = caps;
        return caps;
      } catch (err) {
        global._schemaEnsurePromise = undefined;
        throw err;
      }
    })();
  }

  return global._schemaEnsurePromise;
}

export * from "./schema/index.ts";
