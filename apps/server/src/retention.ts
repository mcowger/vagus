import { sql, type SqlBool } from "kysely";
import type { Db } from "./db/connection";
import { log } from "./log";

// Deletes pipeline data older than `retentionDays`, then VACUUMs to give the space back.
// Deleting a run cascades to its stages, clusters, selections, digests, citations, and
// notification log. Settings, sources, profiles, users, and feedback are never touched.
// processed_key is kept so feeds don't re-ingest old items.
export async function pruneOldData(db: Db, retentionDays: number) {
	const modifier = `-${retentionDays} days`;
	const olderThanCutoff = (column: string) =>
		sql<SqlBool>`julianday(${sql.ref(column)}) < julianday('now', ${modifier})`;

	const runs = await db.kysely
		.deleteFrom("run")
		.where(olderThanCutoff("started_at"))
		.executeTakeFirst();
	const articles = await db.kysely
		.deleteFrom("article")
		.where(olderThanCutoff("created_at"))
		.executeTakeFirst();
	const llmUsage = await db.kysely
		.deleteFrom("llm_usage")
		.where(olderThanCutoff("created_at"))
		.executeTakeFirst();

	db.sqlite.run("VACUUM");

	const result = {
		retentionDays,
		runs: Number(runs.numDeletedRows),
		articles: Number(articles.numDeletedRows),
		llmUsage: Number(llmUsage.numDeletedRows),
	};
	log.info("Pruned old data", result);
	return result;
}
