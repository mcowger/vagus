import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database as SQLite } from "bun:sqlite";
import { Kysely } from "kysely";
import { BunSqliteDialect } from "kysely-bun-sqlite";
import type { Database } from "../db/schema";
import { migrateToLatest } from "../db/migrate";
import { sendDigestNotification } from "./ntfy";

describe("Pushover digest notifications", () => {
	let sqlite: SQLite;
	let db: Kysely<Database>;
	let originalFetch: typeof fetch;
	let digestId: number;
	let profileId: number;
	beforeEach(async () => {
		sqlite = new SQLite(":memory:");
		db = new Kysely<Database>({ dialect: new BunSqliteDialect({ database: sqlite }) });
		await migrateToLatest(db);
		originalFetch = globalThis.fetch;
		const profile = await db
			.insertInto("interest_profile")
			.values({
				user_id: "user",
				name: "Test",
				ntfy_topic: "topic",
				profile_embedding: null,
				pushover_user_key: "user-secret",
				pushover_app_token: "app-secret",
			})
			.returningAll()
			.executeTakeFirstOrThrow();
		profileId = profile.id;
		const run = await db
			.insertInto("run")
			.values({ trigger: "manual", status: "complete", finished_at: null, stats: null })
			.returningAll()
			.executeTakeFirstOrThrow();
		const digest = await db
			.insertInto("digest")
			.values({
				run_id: run.id,
				user_id: "user",
				profile_id: profile.id,
				executive_summary: "Summary [art_123]",
				why_it_matters: "",
			})
			.returningAll()
			.executeTakeFirstOrThrow();
		digestId = digest.id;
	});
	afterEach(async () => {
		globalThis.fetch = originalFetch;
		await db.destroy();
		sqlite.close();
	});

	test("sends both channels and debounces them independently", async () => {
		const requests: Array<{ url: string; init?: RequestInit }> = [];
		globalThis.fetch = (async (url, init) => {
			requests.push({ url: String(url), init });
			return new Response(JSON.stringify({ status: 1, request: "request-id" }));
		}) as typeof fetch;
		expect((await sendDigestNotification(db, digestId, "user")).sent).toBe(true);
		expect((await sendDigestNotification(db, digestId, "user", undefined, "pushover")).sent).toBe(
			true,
		);
		expect((await sendDigestNotification(db, digestId, "user", undefined, "pushover")).reason).toBe(
			"Already sent",
		);
		expect(requests).toHaveLength(2);
		expect(requests[1].url).toBe("https://api.pushover.net/1/messages.json");
		const body = requests[1].init?.body as FormData;
		expect(body.get("token")).toBe("app-secret");
		expect(body.get("user")).toBe("user-secret");
		expect(body.get("message")).toBe("Summary");
		expect(body.get("url")).toBe(`http://localhost:5173/digests/${digestId}`);
		const logs = await db.selectFrom("notification_log").selectAll().orderBy("id").execute();
		expect(logs.map((row) => row.provider)).toEqual(["ntfy", "pushover"]);
		expect(JSON.stringify(logs)).not.toContain("secret");
	});

	test("treats API errors and invalid responses as failures without leaking credentials", async () => {
		for (const response of [
			new Response(JSON.stringify({ status: 0, errors: ["user-secret"] }), { status: 200 }),
			new Response("not json", { status: 502 }),
		]) {
			globalThis.fetch = (async () => response) as unknown as typeof fetch;
			const result = await sendDigestNotification(db, digestId, "user", undefined, "pushover");
			expect(result.sent).toBe(false);
			expect(result.error).toBe("Pushover request failed");
		}
		const logs = await db.selectFrom("notification_log").selectAll().execute();
		expect(logs.map((row) => row.status)).toEqual(["failed", "failed"]);
		expect(JSON.stringify(logs)).not.toContain("secret");
	});

	test("skips missing credentials and retries failures without exposing secrets", async () => {
		await db
			.updateTable("interest_profile")
			.set({ pushover_app_token: null })
			.where("id", "=", profileId)
			.execute();
		expect(
			(await sendDigestNotification(db, digestId, "user", undefined, "pushover")).skipped,
		).toBe(true);
		await db
			.updateTable("interest_profile")
			.set({ pushover_app_token: "app-secret" })
			.where("id", "=", profileId)
			.execute();
		globalThis.fetch = (async () =>
			new Response(JSON.stringify({ status: 0, errors: ["app-secret"] }), {
				status: 400,
			})) as unknown as typeof fetch;
		expect((await sendDigestNotification(db, digestId, "user", undefined, "pushover")).error).toBe(
			"Pushover request failed",
		);
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({ status: 1, request: "request-id" }),
			)) as unknown as typeof fetch;
		expect((await sendDigestNotification(db, digestId, "user", undefined, "pushover")).sent).toBe(
			true,
		);
		const logs = await db.selectFrom("notification_log").selectAll().execute();
		expect(logs.map((row) => row.status)).toEqual(["failed", "sent"]);
		expect(JSON.stringify(logs)).not.toContain("secret");
	});
});
