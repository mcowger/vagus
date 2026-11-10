import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database as SQLite } from "bun:sqlite";
import { Kysely } from "kysely";
import { BunSqliteDialect } from "kysely-bun-sqlite";
import type { Database } from "../db/schema";
import { migrateToLatest } from "../db/migrate";
import type { Job } from "plainjob";
import { ASSEMBLE_DIGEST_JOB_TYPE, type AssembleDigestJobData } from "../queue/synthesis-contracts";
import { parseDigestResult, processAssembleDigestJob } from "./assemble-digest";

describe("Stage C Assemble Digest Worker", () => {
	let sqlite: SQLite;
	let db: Kysely<Database>;

	beforeEach(async () => {
		sqlite = new SQLite(":memory:");
		db = new Kysely<Database>({
			dialect: new BunSqliteDialect({ database: sqlite }),
		});
		await migrateToLatest(db);
		globalThis.fetch = (async () =>
			new Response(
				JSON.stringify({
					choices: [
						{
							message: {
								content: JSON.stringify({
									key_takeaways: [],
									why_it_matters: "Test significance.",
									key_quotes: [],
									topics: ["OpenAI", "Model benchmarks"],
								}),
							},
						},
					],
					usage: { prompt_tokens: 10, completion_tokens: 5 },
				}),
			)) as unknown as typeof fetch;
		await db
			.insertInto("provider_config")
			.values({
				provider: "test-llm",
				api_key: "test-key",
				enabled: 1,
				config: JSON.stringify({ baseUrl: "https://test.invalid/v1" }),
			})
			.execute();
		await db
			.insertInto("task_model")
			.values({ task_name: "stage_c_assembly", provider: "test-llm", model_name: "test-model" })
			.execute();
	});

	afterEach(async () => {
		await db.destroy();
		sqlite.close();
	});

	describe("parseDigestResult", () => {
		test("parses valid JSON response", () => {
			const json = JSON.stringify({
				key_takeaways: ["Takeaway 1", "Takeaway 2"],
				why_it_matters: "Why it matters test",
				key_quotes: [{ quote: "Sample quote", citation: "art_1" }],
			});

			const res = parseDigestResult(json);
			expect(res.key_takeaways).toEqual(["Takeaway 1", "Takeaway 2"]);
			expect(res.why_it_matters).toBe("Why it matters test");
			expect(res.key_quotes).toEqual([{ quote: "Sample quote", citation: "art_1" }]);
		});

		test("strips markdown code blocks before parsing", () => {
			const raw =
				"```json\n" +
				JSON.stringify({
					key_takeaways: ["Item 1"],
					why_it_matters: "Important",
					key_quotes: [],
				}) +
				"\n```";

			const res = parseDigestResult(raw);
			expect(res.key_takeaways).toEqual(["Item 1"]);
			expect(res.why_it_matters).toBe("Important");
		});

		test("returns fallback object when text is not valid JSON", () => {
			const res = parseDigestResult("Plain text completion output");
			expect(res.key_takeaways).toEqual([]);
			expect(res.why_it_matters).toBe("Key developments matching your specified interest profile.");
			expect(res.key_quotes).toEqual([]);
		});

		test("keeps up to 10 unique, short topics", () => {
			const res = parseDigestResult(
				JSON.stringify({
					key_takeaways: [],
					why_it_matters: "Important",
					key_quotes: [],
					topics: [
						"Nvidia",
						"nvidia",
						"",
						"A topic so long it reads like a sentence and not a keyword",
						...Array.from({ length: 12 }, (_, i) => `Topic ${i}`),
					],
				}),
			);
			expect(res.topics).toEqual(["Nvidia", ...Array.from({ length: 9 }, (_, i) => `Topic ${i}`)]);
		});
	});

	describe("processAssembleDigestJob", () => {
		test("fetches digest clusters, calls LLM, and updates digest row", async () => {
			const run = await db
				.insertInto("run")
				.values({
					trigger: "manual",
					status: "running",
					started_at: new Date().toISOString(),
					finished_at: null,
					stats: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const stage = await db
				.insertInto("run_stage")
				.values({
					run_id: run.id,
					stage: "stage_c",
					expected: 1,
					completed: 0,
					status: "running",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const userId = "user-test-123";

			const digest = await db
				.insertInto("digest")
				.values({
					run_id: run.id,
					user_id: userId,
					executive_summary: "",
					key_takeaways: "[]",
					why_it_matters: "",
					key_quotes: "[]",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const source = await db
				.insertInto("source")
				.values({
					type: "rss",
					name: "News Source",
					url: "https://example.com/rss",
					enabled: 1,
					owner_user_id: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const article = await db
				.insertInto("article")
				.values({
					identity_key: "art-10",
					source_id: source.id,
					title: "AI Breakthrough Announced",
					url: "https://example.com/ai-breakthrough",
					content: "A major AI breakthrough was announced today with performance gains.",
					stage_a_bullet: "Major AI breakthrough announced with high gains.",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const cluster = await db
				.insertInto("cluster")
				.values({
					run_id: run.id,
					primary_article_id: article.id,
					summary_title: "AI Breakthrough",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const digestCluster = await db
				.insertInto("digest_cluster")
				.values({
					digest_id: digest.id,
					cluster_id: cluster.id,
					title: "Major AI Breakthrough",
					summary: "New AI model sets benchmarks across standard tests.",
					perspectives: JSON.stringify([
						"Consensus on efficiency gains",
						"Concerns on open weights",
					]),
					timeline: JSON.stringify(["July 2026: Benchmark released"]),
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			await db
				.insertInto("citation")
				.values({
					digest_id: digest.id,
					digest_cluster_id: digestCluster.id,
					article_id: article.id,
					citation_key: "art_10",
				})
				.execute();

			const jobData: AssembleDigestJobData = {
				runId: run.id,
				stageId: stage.id,
				userId,
			};

			const job = {
				id: 99,
				type: ASSEMBLE_DIGEST_JOB_TYPE,
				data: jobData,
				status: "pending",
			} as any;

			await processAssembleDigestJob(db, job);

			const updatedDigest = await db
				.selectFrom("digest")
				.selectAll()
				.where("id", "=", digest.id)
				.executeTakeFirstOrThrow();

			expect(updatedDigest.executive_summary).toBe("");
			expect(updatedDigest.key_takeaways).not.toBe("");
			expect(JSON.parse(updatedDigest.key_takeaways)).toBeArray();
			expect(JSON.parse(updatedDigest.topics)).toEqual(["OpenAI", "Model benchmarks"]);

			const llmLogs = await db
				.selectFrom("llm_usage")
				.selectAll()
				.where("task_name", "=", "stage_c_assembly")
				.execute();

			expect(llmLogs.length).toBe(1);
			expect(llmLogs[0].run_id).toBe(run.id);

			const updatedStage = await db
				.selectFrom("run_stage")
				.selectAll()
				.where("id", "=", stage.id)
				.executeTakeFirstOrThrow();

			expect(updatedStage.completed).toBe(1);
			expect(updatedStage.status).toBe("complete");
		});
		test("dispatches ntfy notification when user has configured ntfy_topic", async () => {
			const userId = "user-notif-auto";
			const now = new Date().toISOString();

			// Set up user profile with ntfy_topic
			await db
				.insertInto("interest_profile")
				.values({
					user_id: userId,
					name: "Notifier Profile",
					keywords: "[]",
					topics: "[]",
					entities: "[]",
					include_rules: "[]",
					exclude_rules: "[]",
					ntfy_topic: "my-test-ntfy-topic",
					is_default: 1,
					created_at: now,
					updated_at: now,
				})
				.execute();

			const run = await db
				.insertInto("run")
				.values({ started_at: now, status: "running", trigger: "manual" })
				.returningAll()
				.executeTakeFirstOrThrow();
			const source = await db
				.insertInto("source")
				.values({
					type: "rss",
					name: "News Source",
					url: "https://example.com/rss",
					enabled: 1,
					owner_user_id: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const article = await db
				.insertInto("article")
				.values({
					identity_key: "key-art1",
					source_id: source.id,
					title: "Article Title",
					url: "https://example.com/art1",
					content: "Content",
					created_at: now,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const stage = await db
				.insertInto("run_stage")
				.values({
					run_id: run.id,
					stage: "assemble",
					expected: 1,
					completed: 0,
					status: "running",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const digest = await db
				.insertInto("digest")
				.values({
					run_id: run.id,
					user_id: userId,
					executive_summary: "Test Summary",
					why_it_matters: "Test Importance",
					key_takeaways: "[]",
					key_quotes: "[]",
					created_at: now,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const cluster = await db
				.insertInto("cluster")
				.values({
					run_id: run.id,
					primary_article_id: article.id,
					summary_title: "Sample Cluster Title",
					created_at: now,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			await db
				.insertInto("digest_cluster")
				.values({
					digest_id: digest.id,
					cluster_id: cluster.id,
					title: "Sample Cluster Title",
					summary: "Sample Cluster Summary",
					perspectives: "[]",
					timeline: "[]",
					created_at: now,
				})
				.execute();

			const sentUrls: string[] = [];
			const origFetch = globalThis.fetch;
			globalThis.fetch = (async (url: string | URL | Request) => {
				const urlStr = String(url);
				if (urlStr.includes("ntfy")) {
					sentUrls.push(urlStr);
					return new Response("ok", { status: 200 });
				}
				return new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									content: JSON.stringify({
										key_takeaways: ["Takeaway 1"],
										why_it_matters: "Matter 1",
										key_quotes: [],
									}),
								},
							},
						],
					}),
					{ status: 200 },
				);
			}) as unknown as typeof fetch;

			try {
				const jobData: AssembleDigestJobData = {
					runId: run.id,
					stageId: stage.id,
					userId,
				};

				await processAssembleDigestJob(db, {
					id: 101,
					type: ASSEMBLE_DIGEST_JOB_TYPE,
					data: JSON.stringify(jobData),
					status: "pending",
				} as unknown as Job);

				expect(sentUrls.length).toBe(1);
				expect(sentUrls[0]).toBe("https://ntfy.sh/my-test-ntfy-topic");

				const logs = await db
					.selectFrom("notification_log")
					.selectAll()
					.where("digest_id", "=", digest.id)
					.execute();

				expect(logs.length).toBe(1);
				expect(logs[0].status).toBe("sent");
				expect(logs[0].topic).toBe("my-test-ntfy-topic");
			} finally {
				globalThis.fetch = origFetch;
			}
		});

		test("fails the stage when digest clusters are missing", async () => {
			const run = await db
				.insertInto("run")
				.values({
					trigger: "manual",
					status: "running",
					started_at: new Date().toISOString(),
					finished_at: null,
					stats: null,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const stage = await db
				.insertInto("run_stage")
				.values({
					run_id: run.id,
					stage: "stage_c",
					expected: 1,
					completed: 0,
					status: "running",
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			const jobData: AssembleDigestJobData = {
				runId: run.id,
				stageId: stage.id,
				userId: "non-existent-user",
			};

			const job = {
				id: 100,
				type: ASSEMBLE_DIGEST_JOB_TYPE,
				data: jobData,
				status: "pending",
			} as any;

			await expect(processAssembleDigestJob(db, job)).rejects.toThrow("No digest clusters found");

			const updatedStage = await db
				.selectFrom("run_stage")
				.selectAll()
				.where("id", "=", stage.id)
				.executeTakeFirstOrThrow();

			expect(updatedStage.completed).toBe(0);
			expect(updatedStage.status).toBe("failed");

			const updatedRun = await db
				.selectFrom("run")
				.selectAll()
				.where("id", "=", run.id)
				.executeTakeFirstOrThrow();
			expect(updatedRun.status).toBe("failed");
		});
	});
});
