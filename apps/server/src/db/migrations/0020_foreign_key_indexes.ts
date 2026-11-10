import { type Kysely } from "kysely";

// SQLite doesn't index foreign key columns. Without these, each cascading delete
// scans the child table once per parent row, which makes retention cleanup unusable.
const INDEXES: [table: string, column: string][] = [
	["article", "run_id"],
	["cluster", "run_id"],
	["cluster", "primary_article_id"],
	["cluster_article", "cluster_id"],
	["cluster_article", "article_id"],
	["user_selected_cluster", "run_id"],
	["user_selected_cluster", "cluster_id"],
	["digest", "run_id"],
	["digest_cluster", "digest_id"],
	["digest_cluster", "cluster_id"],
	["citation", "digest_id"],
	["citation", "digest_cluster_id"],
	["citation", "article_id"],
	["notification_log", "digest_id"],
	["llm_usage", "run_id"],
];

export async function up(db: Kysely<unknown>): Promise<void> {
	for (const [table, column] of INDEXES) {
		await db.schema
			.createIndex(`${table}_${column}_idx`)
			.ifNotExists()
			.on(table)
			.column(column)
			.execute();
	}
}

export async function down(db: Kysely<unknown>): Promise<void> {
	for (const [table, column] of INDEXES) {
		await db.schema.dropIndex(`${table}_${column}_idx`).ifExists().execute();
	}
}
