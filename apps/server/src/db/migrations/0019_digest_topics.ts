import { type Kysely } from "kysely";

export async function up(db: Kysely<unknown>): Promise<void> {
	await db.schema
		.alterTable("digest")
		.addColumn("topics", "text", (col) => col.notNull().defaultTo("[]"))
		.execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
	await db.schema.alterTable("digest").dropColumn("topics").execute();
}
