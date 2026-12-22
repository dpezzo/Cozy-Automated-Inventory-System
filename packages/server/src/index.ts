import "dotenv/config";
import express from "express";
import session from "express-session";
import path from "node:path";
import { initRepository, getDbDriver } from "./db";
import { createSessionStore } from "./sessionStore";
import { router, errorHandler } from "./routes";
import { requireAuth } from "./auth";
import { startAutopilotPoller } from "./autopilot/poller";
import { startDownloadScheduler } from "./autopilot/scheduledDownload";
import { startAutoPurgeScheduler } from "./domain/autoPurge";
import { setupChat } from "./chat/setup";
import { FeedUnavailableError, getFeedToken, recordFetch, renderFeed, startFeedRefreshScheduler, tokenMatches } from "./domain/shopperApprovedFeed";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} environment variable is required.`);
  return value;
}

async function main() {
  const driver = getDbDriver();
  const repo = await initRepository();
  // eslint-disable-next-line no-console
  console.log(`Database driver: ${driver}`);

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "5mb" }));

  // Minimal request log for /api traffic -- without this, a request that
  // never reaches the server and a request that reaches it but hangs are
  // indistinguishable from the outside.
  app.use((req, res, next) => {
    if (!req.path.startsWith("/api")) {
      next();
      return;
    }
    const start = Date.now();
    res.on("finish", () => {
      // eslint-disable-next-line no-console
      console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`);
    });
    next();
  });

  // Website chat bot (T30): public chat route, mounted before the session middleware so it can never set a cookie.
  const chat = await setupChat(app, driver);

  // Cookie "secure" must reflect whether the connection is actually HTTPS,
  // not merely NODE_ENV: this app is served over plain http://localhost in
  // its default native deployment, and a "secure" cookie is silently
  // dropped (no Set-Cookie header at all) over a non-TLS connection. Set
  // COOKIE_SECURE=true only when running behind a TLS-terminating proxy.
  const cookieSecure = process.env.COOKIE_SECURE === "true";
  app.set("trust proxy", 1);
  app.use(
    session({
      store: await createSessionStore(repo),
      secret: requireEnv("SESSION_SECRET"),
      name: "cw.sid",
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: cookieSecure,
        maxAge: 1000 * 60 * 60 * 12,
      },
    }),
  );

  // Render sets RENDER_GIT_COMMIT, Railway sets RAILWAY_GIT_COMMIT_SHA;
  // neither is set for a native-Windows/local run.
  const commitSha = process.env.RENDER_GIT_COMMIT ?? process.env.RAILWAY_GIT_COMMIT_SHA ?? null;
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", dbDriver: driver, commitSha });
  });

  // Public product feed for Shopper Approved. The secret in the link is the only access control, so a
  // wrong or missing token looks exactly like a page that does not exist.
  app.get("/feeds/shopperapproved/:file", async (req, res, next) => {
    try {
      const given = String(req.params.file ?? "").replace(/\.csv$/, "");
      if (!tokenMatches(given, await getFeedToken())) {
        res.status(404).type("text/plain").send("Not found");
        return;
      }
      const feed = await renderFeed();
      await recordFetch();
      res.set("Cache-Control", "no-store");
      res.type("text/csv").send(feed.csv);
    } catch (err) {
      if (err instanceof FeedUnavailableError) {
        res.status(503).type("text/plain").send("The feed is temporarily unavailable.");
        return;
      }
      next(err);
    }
  });

  // Chatbot admin screens (T30): behind the hub sign-in, then limited to Cale and Darren inside the router.
  if (chat.adminRouter) app.use("/api/chat-admin", requireAuth, chat.adminRouter);

  app.use("/api", router);

  // Serve the built React app as static files (single-process modular
  // monolith deployment; no separate frontend server or CDN needed).
  // Uploaded/generated private files live under data/files, never here.
  const webDist = path.resolve(__dirname, "../../web/dist");
  app.use(express.static(webDist));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api")) {
      next();
      return;
    }
    res.sendFile(path.join(webDist, "index.html"), (err) => {
      if (err) next();
    });
  });

  app.use(errorHandler);

  const port = Number(process.env.PORT ?? 3000);
  const server = app.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`CozyWinters Olliix reconciliation server listening on port ${port}`);
  });

  const autopilotPoller = startAutopilotPoller();
  const downloadScheduler = startDownloadScheduler();
  const autoPurgeScheduler = startAutoPurgeScheduler();
  const feedRefreshScheduler = startFeedRefreshScheduler();

  function shutdown() {
    // eslint-disable-next-line no-console
    console.log("Shutting down...");
    autopilotPoller?.stop();
    downloadScheduler.stop();
    autoPurgeScheduler.stop();
    feedRefreshScheduler.stop();
    chat.stop();
    server.close(() => process.exit(0));
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("Failed to start server:", err);
  process.exit(1);
});
