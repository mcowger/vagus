import { afterEach, beforeEach, expect, test } from "bun:test";
import { createDb, type Db } from "./db/connection";
import { migrateToLatest } from "./db/migrate";
import { pruneOldData } from "./retention";

let db: Db;

beforeEach(async () => {
	db = createDb(":memory:");
	await migrateToLatest(db.kysely);
});

afterEach(() => {
	db.close();
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

async function seedRun(ageDays: number, sourceId: number, label: string) {
	const k = db.kysely;
	const run = await k
		.insertInto("run")
		.values({ trigger: "cron", status: "complete", started_at: daysAgo(ageDays) })
		.returning("id")
		.executeTakeFirstOrThrow();
	const article = await k
		.insertInto("article")
		.values({
			identity_key: label,
			source_id: sourceId,
			title: label,
			url: `https://example.com/${label}`,
			created_at: daysAgo(ageDays),
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	const cluster = await k
		.insertInto("cluster")
		.values({ run_id: run.id, primary_article_id: article.id })
		.returning("id")
		.executeTakeFirstOrThrow();
	const digest = await k
		.insertInto("digest")
		.values({
			run_id: run.id,
			user_id: "user",
			executive_summary: "",
			why_it_matters: "",
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	await k
		.insertInto("digest_cluster")
		.values({ digest_id: digest.id, cluster_id: cluster.id, title: label, summary: "" })
		.execute();
	await k
		.insertInto("llm_usage")
		.values({
			run_id: run.id,
			task_name: "stage_c_assembly",
			provider: "p",
			model_name: "m",
			prompt_tokens: 1,
			completion_tokens: 1,
			estimated_cost: 0,
			created_at: daysAgo(ageDays),
		})
		.execute();
	await k
		.insertInto("processed_key")
		.values({ identity_key: label, source_id: sourceId, processed_at: daysAgo(ageDays) })
		.execute();
}

test("deletes pipeline data older than the retention window and keeps recent data and settings", async () => {
	const k = db.kysely;
	const source = await k
		.insertInto("source")
		.values({ type: "rss", name: "Feed", url: "https://example.com/rss", enabled: 1 })
		.returning("id")
		.executeTakeFirstOrThrow();
	const settingsBefore = await k.selectFrom("system_setting").selectAll().execute();
	expect(settingsBefore.length).toBeGreaterThan(0);
	await seedRun(31, source.id, "old");
	await seedRun(29, source.id, "recent");

	expect(await pruneOldData(db, 30)).toEqual({
		retentionDays: 30,
		runs: 1,
		articles: 1,
		llmUsage: 1,
	});

	const remaining = async (table: "digest" | "digest_cluster" | "cluster" | "article" | "run") =>
		Number(
			(
				await k
					.selectFrom(table)
					.select((eb) => eb.fn.countAll().as("n"))
					.executeTakeFirstOrThrow()
			).n,
		);
	for (const table of ["run", "article", "cluster", "digest", "digest_cluster"] as const) {
		expect(await remaining(table)).toBe(1);
	}
	expect((await k.selectFrom("article").select("title").executeTakeFirstOrThrow()).title).toBe(
		"recent",
	);
	// Settings, sources, and ingestion dedup keys survive.
	expect(await k.selectFrom("system_setting").selectAll().execute()).toEqual(settingsBefore);
	expect(await k.selectFrom("source").selectAll().execute()).toHaveLength(1);
	expect(await k.selectFrom("processed_key").selectAll().execute()).toHaveLength(2);
});
