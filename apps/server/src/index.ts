import { Hono } from "hono";
import { cors } from "hono/cors";
import { trpcServer } from "@hono/trpc-server";
// Bun bundles the web SPA from source (fullstack, no Vite). Track C owns the
// real app under apps/web; this import is the SPA entry served at /*.
import index from "../../web/index.html";
import { auth, initAuthSchema } from "./auth";
import { config } from "./config";
import { devLogin, isDevAuthEnabled } from "./dev-auth";
import { db } from "./db/connection";
import { migrateToLatest } from "./db/migrate";
import { pruneOldData } from "./retention";
import { log, requestLogger } from "./log";
import { queue, startWorker, stopWorker } from "./queue";
import { startScheduler, stopScheduler } from "./scheduler";
import { createContext } from "./trpc/context";
import { appRouter } from "./trpc/router";

// --- Hono app: API surface (TECHNICAL_DESIGN §2) --------------------------
const app = new Hono();

const webPublicDirectory = new URL("../../web/public/", import.meta.url);
const faviconAssets = {
	"/favicon.ico": { file: "favicon.ico", contentType: "image/x-icon" },
	"/favicon-16.png": { file: "favicon-16.png", contentType: "image/png" },
	"/favicon-32.png": { file: "favicon-32.png", contentType: "image/png" },
	"/favicon-48.png": { file: "favicon-48.png", contentType: "image/png" },
	"/apple-touch-icon.png": {
		file: "apple-touch-icon.png",
		contentType: "image/png",
	},
	"/icon-192.png": { file: "icon-192.png", contentType: "image/png" },
	"/icon-512.png": { file: "icon-512.png", contentType: "image/png" },
	"/site.webmanifest": {
		file: "site.webmanifest",
		contentType: "application/manifest+json",
	},
} as const;

app.use("*", requestLogger());
app.use(
	"*",
	cors({
		origin: (origin) => origin ?? "*",
		credentials: true,
	}),
);

for (const [path, asset] of Object.entries(faviconAssets)) {
	app.get(path, (c) => {
		c.header("Cache-Control", "public, max-age=31536000, immutable");
		return new Response(Bun.file(new URL(asset.file, webPublicDirectory)), {
			headers: { "Content-Type": asset.contentType },
		});
	});
}

app.use(
	"/trpc/*",
	trpcServer({
		router: appRouter,
		// @hono/trpc-server types createContext as returning a plain record; our
		// Context is structurally compatible (the router binds its real type).
		createContext: (_opts, c) =>
			createContext({ req: c.req.raw }) as unknown as Promise<Record<string, unknown>>,
	}),
);

// /api/auth/* → BetterAuth
app.all("/api/auth/*", async (c) => {
	log.info("Auth API request received", {
		method: c.req.method,
		path: c.req.path,
		cookieHeader: c.req.header("cookie") ? "present" : "missing",
		origin: c.req.header("origin") || c.req.header("referer") || "none",
		host: c.req.header("host") || "none",
		xForwardedProto: c.req.header("x-forwarded-proto") || "none",
	});
	const res = await auth.handler(c.req.raw);
	log.info("Auth API response produced", {
		path: c.req.path,
		status: res.status,
		setCookieHeader: res.headers.get("set-cookie") ? "present" : "missing",
	});
	return res;
});

// /dev/login → dev/test-only session mint (gated). Simulates a Google sign-in
// without the OAuth redirect so agents/CI can authenticate. Never mounted in
// production or when DEV_AUTH_ENABLED is unset.
if (isDevAuthEnabled()) {
	log.warn("DEV auth enabled: mounting POST /dev/login (non-production only)");
	app.post("/dev/login", async (c) => {
		let email: string | undefined;
		try {
			const body = (await c.req.json()) as { email?: string };
			email = body.email;
		} catch {
			return c.json({ error: "invalid JSON body" }, 400);
		}
		if (!email) {
			return c.json({ error: "email is required" }, 400);
		}
		try {
			const { setCookie, userId, role } = await devLogin(email);
			c.header("set-cookie", setCookie);
			return c.json({ ok: true, userId, role });
		} catch (err) {
			// Disallowed email / disabled account → 403 (mirrors real login rejection).
			return c.json({ error: String((err as Error).message ?? err) }, 403);
		}
	});
}

// /healthz → Track D refines (structured checks). Real liveness check with DB query.
app.get("/healthz", (c) => {
	try {
		db.sqlite.query("SELECT 1").get();
		return c.json(
			{
				status: "ok",
				db: "ok",
				version: process.env.APP_VERSION ?? "dev",
				builtAt: process.env.BUILD_DATE ?? "unknown",
			},
			200,
		);
	} catch (err) {
		log.error("health check failed", { error: String(err) });
		return c.json(
			{
				status: "degraded",
				db: "error",
				version: process.env.APP_VERSION ?? "dev",
				builtAt: process.env.BUILD_DATE ?? "unknown",
			},
			503,
		);
	}
});

// --- Boot: migrate → serve → start worker ---------------------------------
async function main(): Promise<void> {
	await migrateToLatest(db.kysely);
	await initAuthSchema(auth);
	log.info("migrations applied");

	const server = Bun.serve({
		port: config.port,
		development: config.nodeEnv !== "production",
		routes: {
			// More specific routes take priority over the "/*" SPA catch-all.
			"/trpc/*": (req) => app.fetch(req),
			"/api/auth/*": (req) => app.fetch(req),
			// Always routed to Hono; the handler is only mounted under the dev gate,
			// so this 404s in production.
			"/dev/login": (req) => app.fetch(req),
			"/healthz": (req) => app.fetch(req),
			"/favicon.ico": (req) => app.fetch(req),
			"/favicon-16.png": (req) => app.fetch(req),
			"/favicon-32.png": (req) => app.fetch(req),
			"/favicon-48.png": (req) => app.fetch(req),
			"/apple-touch-icon.png": (req) => app.fetch(req),
			"/icon-192.png": (req) => app.fetch(req),
			"/icon-512.png": (req) => app.fetch(req),
			"/site.webmanifest": (req) => app.fetch(req),
			"/*": index,
		},
	});
	log.info("server listening", { port: server.port });

	await startWorker();
	log.info("worker started");
	await startScheduler(db.kysely, queue);

	// Daily at 3am Pacific, outside the pipeline's run times.
	const retentionCron = Bun.cron(
		"0 3 * * *",
		async () => {
			try {
				await pruneOldData(db, config.dataRetentionDays);
			} catch (err) {
				log.error("Failed to prune old data", { error: String(err) });
			}
		},
		{ tz: "America/Los_Angeles" },
	);

	// --- Graceful shutdown (TECHNICAL_DESIGN §2) --------------------------
	let shuttingDown = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (shuttingDown) return;
		shuttingDown = true;
		log.info("shutting down", { signal });
		await server.stop(); // stop accepting new connections
		stopScheduler();
		retentionCron.stop();
		await stopWorker(); // drain in-flight jobs
		db.close();
		log.info("shutdown complete");
		process.exit(0);
	};
	process.on("SIGTERM", () => void shutdown("SIGTERM"));
	process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
	log.error("fatal boot error", { error: String(err) });
	process.exit(1);
});
