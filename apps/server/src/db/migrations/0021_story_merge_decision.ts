import type { Kysely } from "kysely";

// Topic bucketing was replaced by the story-group merge pass (clustering_llm_merge_* settings),
// and event_identity_merge moved from a JSON chat prompt to a decision-model yes/no question.
// Old prompt overrides follow the chat format, so drop them in favour of the new defaults.
const TOPIC_SETTING_KEYS = [
	"clustering_topic_min_frequency",
	"clustering_topic_subcluster_threshold",
	"clustering_topic_validation_max_buckets",
];
const MERGE_PROMPT_KEYS = [
	"prompt_event_identity_merge_system",
	"prompt_event_identity_merge_user",
];

export async function up(db: Kysely<unknown>): Promise<void> {
	await (db as Kysely<any>)
		.deleteFrom("system_setting")
		.where("key", "in", [...TOPIC_SETTING_KEYS, ...MERGE_PROMPT_KEYS])
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await (db as Kysely<any>)
		.insertInto("system_setting")
		.values([
			{ key: "clustering_topic_min_frequency", value: "3" },
			{ key: "clustering_topic_subcluster_threshold", value: "0.65" },
			{ key: "clustering_topic_validation_max_buckets", value: "20" },
		])
		.onConflict((conflict) => conflict.column("key").doNothing())
		.execute();
}
