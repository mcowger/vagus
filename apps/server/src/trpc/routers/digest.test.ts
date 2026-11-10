import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Kysely } from "kysely";
import { createDb } from "../../db/connection";
import { migrateToLatest } from "../../db/migrate";
import type { Database } from "../../db/schema";
import { appRouter } from "../router";

let dbObj: ReturnType<typeof createDb>;
let db: Kysely<Database>;

beforeEach(async () => {
	dbObj = createDb(":memory:");
	db = dbObj.kysely;
	await migrateToLatest(db);
});

afterEach(() => {
	dbObj.close();
});

function createCaller(userId?: string) {
	return appRouter.createCaller({
		db,
		user: userId
			? {
					id: userId,
					email: `${userId}@example.com`,
					name: userId,
					role: "user",
					isDisabled: false,
				}
			: null,
		session: null,
	});
}

test("names digests from their own cluster titles and date, including empty clusters", async () => {
	const run = await db
		.insertInto("run")
		.values({ trigger: "manual", status: "complete", started_at: "2026-07-23T00:00:00.000Z" })
		.returning("id")
		.executeTakeFirstOrThrow();
	const profile = await db
		.insertInto("interest_profile")
		.values({
			user_id: "owner",
			name: "Profile",
			keywords: "[]",
			topics: "[]",
			entities: "[]",
			include_rules: "[]",
			exclude_rules: "[]",
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const makeDigest = (created_at: string) =>
		db
			.insertInto("digest")
			.values({
				run_id: run.id,
				user_id: "owner",
				profile_id: profile.id,
				executive_summary: "Summary",
				key_takeaways: "[]",
				why_it_matters: "Context",
				key_quotes: "[]",
				created_at,
			})
			.returning("id")
			.executeTakeFirstOrThrow();
	const first = await makeDigest("2026-05-26T12:00:00.000Z");
	const empty = await makeDigest("2026-05-27T12:00:00.000Z");
	const source = await db
		.insertInto("source")
		.values({
			type: "rss",
			name: "Feed",
			url: "https://example.com/rss",
			enabled: 1,
			owner_user_id: null,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const article = await db
		.insertInto("article")
		.values({
			identity_key: "article",
			source_id: source.id,
			title: "Article",
			url: "https://example.com/article",
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const clusters = await db
		.insertInto("cluster")
		.values([
			{ run_id: run.id, primary_article_id: article.id },
			{ run_id: run.id, primary_article_id: article.id },
		])
		.returning("id")
		.execute();
	await db
		.insertInto("digest_cluster")
		.values([
			{
				digest_id: first.id,
				cluster_id: clusters[0].id,
				title: "The Quantum Computing Breakthrough and Quantum Chips",
				summary: "",
			},
			{
				digest_id: first.id,
				cluster_id: clusters[1].id,
				title: "Solar Energy Storage Advances",
				summary: "",
			},
		])
		.execute();
	const caller = createCaller("owner");
	const listed = await caller.digest.list();
	expect(listed.find((digest) => digest.id === first.id)?.name).toBe(
		"May 26 · Quantum, Computing, Breakthrough, Chips, Solar, Energy, Storage, Advances",
	);
	expect(listed.find((digest) => digest.id === empty.id)?.name).toBe("May 27");
	expect((await caller.digest.getById({ id: first.id })).name).toBe(
		"May 26 · Quantum, Computing, Breakthrough, Chips, Solar, Energy, Storage, Advances",
	);
	expect((await caller.digest.getById({ id: empty.id })).name).toBe("May 27");
});
test("lists only current user's profile digests and hides other users' digest details", async () => {
	const run = await db
		.insertInto("run")
		.values({ trigger: "manual", status: "complete", started_at: "2026-07-23T00:00:00.000Z" })
		.returning("id")
		.executeTakeFirstOrThrow();
	const profiles = await Promise.all(
		["owner", "other"].map((user_id) =>
			db
				.insertInto("interest_profile")
				.values({
					user_id,
					name: `${user_id} profile`,
					keywords: "[]",
					topics: "[]",
					entities: "[]",
					include_rules: "[]",
					exclude_rules: "[]",
				})
				.returning("id")
				.executeTakeFirstOrThrow(),
		),
	);
	const digests = await Promise.all(
		profiles.map((profile, index) =>
			db
				.insertInto("digest")
				.values({
					run_id: run.id,
					user_id: index === 0 ? "owner" : "other",
					profile_id: profile.id,
					executive_summary: "Private executive summary.",
					key_takeaways: "[]",
					why_it_matters: "Private context.",
					key_quotes: "[]",
				})
				.returning("id")
				.executeTakeFirstOrThrow(),
		),
	);

	const caller = createCaller("owner");
	const listed = await caller.digest.list();
	expect(listed).toHaveLength(1);
	expect(listed[0].id).toBe(digests[0].id);
	await expect(caller.digest.getById({ id: digests[1].id })).rejects.toMatchObject({
		code: "NOT_FOUND",
	});
	expect(await caller.digest.getById({ id: digests[0].id })).toMatchObject({ id: digests[0].id });
});

test("requires authentication to list or retrieve digests", async () => {
	const caller = createCaller();
	await expect(caller.digest.list()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
	await expect(caller.digest.getById({ id: 1 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
});
