import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import path from "path";
import fs from "fs";
import { ensureSchema } from "@workspace/db";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();

// 1. Logger
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// 2. Scoped CORS & body parsing
const allowedOrigins = new Set(
  [
    process.env.APP_URL,
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_ORIGINS || "").split(","),
  ]
    .map((o) => o?.trim().replace(/\/+$/, ""))
    .filter((o): o is string => Boolean(o)),
);

app.use(
  cors({
    origin(origin, callback) {
      // Allow same-origin / non-browser requests without an Origin header
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, "");
      if (allowedOrigins.has(normalized)) return callback(null, true);
      try {
        const host = new URL(normalized).hostname;
        // Allow local development and AI Studio / Vercel preview origins belonging to this deployment
        if (
          host === "localhost" ||
          host === "127.0.0.1" ||
          (process.env.VERCEL_URL && host === process.env.VERCEL_URL) ||
          (process.env.NODE_ENV !== "production" && host.endsWith(".run.app"))
        ) {
          return callback(null, true);
        }
      } catch {
        return callback(null, false);
      }
      return callback(null, false);
    },
    credentials: true,
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-file-password",
      "x-folder-password",
      "x-room-token",
      "x-room-password",
      "x-active-room-id",
    ],
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 3. Top-level health endpoints for Cloud Run, GCP, & Vercel probes
app.get(
  [
    "/health",
    "/healthz",
    "/livez",
    "/readyz",
    "/api/health",
    "/api/healthz",
    "/_ah/health",
    "/_ah/warmup",
  ],
  (_req, res) => {
    res.status(200).json({ status: "ok" });
  },
);

// 4. Auto-bootstrap PostgreSQL tables cleanly on first DB-backed API call
app.use("/api", async (req, _res, next) => {
  if (
    req.path === "/health" ||
    req.path === "/healthz" ||
    req.path === "/webrtc/speedtest"
  ) {
    return next();
  }
  try {
    await ensureSchema();
  } catch (err) {
    logger.warn({ err }, "Database schema bootstrap warning");
  }
  next();
});

// 5. API routes + JSON 404 for unmatched /api paths
app.use("/api", router);
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found" });
});

// 6. Serve static frontend assets when running standalone (Node / Cloud Run)
function getCandidatePublicDirs(): string[] {
  const currentDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();
  return [
    path.resolve(process.cwd(), "dist"),
    path.resolve(process.cwd(), "dist/public"),
    path.resolve(currentDir, ".."),
    path.resolve(currentDir, "../public"),
    path.resolve(process.cwd(), "artifacts/fileit/dist/public"),
    path.resolve(process.cwd(), "artifacts/fileit/dist"),
    path.resolve(currentDir, "../../../dist"),
    path.resolve(currentDir, "../../../dist/public"),
    path.resolve(currentDir, "../../fileit/dist/public"),
    path.resolve(currentDir, "../../fileit/dist"),
  ];
}

function getPublicDir(): string | undefined {
  if (process.env.VERCEL) return undefined;
  const dirs = getCandidatePublicDirs();
  return dirs.find((dir) => fs.existsSync(path.join(dir, "index.html")));
}

app.use((req, res, next) => {
  const publicDir = getPublicDir();
  if (publicDir && (req.method === "GET" || req.method === "HEAD")) {
    express.static(publicDir)(req, res, next);
  } else {
    next();
  }
});

// Fallback dynamic SPA handler for client-side routing
app.use((req, res, next) => {
  if (process.env.VERCEL || req.path.startsWith("/api") || (req.method !== "GET" && req.method !== "HEAD")) {
    return next();
  }
  const publicDir = getPublicDir();
  if (publicDir) {
    const indexPath = path.join(publicDir, "index.html");
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
  }

  if (req.path === "/" || req.path === "/index.html") {
    return res.status(200).send("<!DOCTYPE html><html><head><title>Fileit</title></head><body><div id='root'></div></body></html>");
  }

  next();
});

// 7. Global error handler
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error({ err }, "Unhandled application error");
  if (!res.headersSent) {
    res.status(err?.status || 500).json({ error: err?.message || "Internal server error" });
  }
});

export default app;
