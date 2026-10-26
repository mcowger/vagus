import { type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema.alterTable("interest_profile").addColumn("pushover_user_key", "text").execute();
	await db.schema.alterTable("interest_profile").addColumn("pushover_app_token", "text").execute();
	await db.schema
		.alterTable("notification_log")
		.addColumn("provider", "text", (col) => col.notNull().defaultTo("ntfy"))
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema.alterTable("notification_log").dropColumn("provider").execute();
	await db.schema.alterTable("interest_profile").dropColumn("pushover_app_token").execute();
	await db.schema.alterTable("interest_profile").dropColumn("pushover_user_key").execute();
}
