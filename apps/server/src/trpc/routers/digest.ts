import { z } from "zod";
import { protectedProcedure, router } from "../trpc";
import { TRPCError } from "@trpc/server";

import { sql } from "kysely";

const fillerWords: Record<string, true> = {
	a: true,
	an: true,
	and: true,
	are: true,
	as: true,
	at: true,
	be: true,
	been: true,
	by: true,
	for: true,
	from: true,
	in: true,
	into: true,
	is: true,
	it: true,
	of: true,
	on: true,
	or: true,
	that: true,
	the: true,
	their: true,
	this: true,
	to: true,
	with: true,
};

function digestName(createdAt: string, titles: string[]): string {
	const date = new Date(createdAt).toLocaleDateString("en-US", {
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});
	const keywords: string[] = [];
	const seen = new Set<string>();
	for (const title of titles) {
		for (const match of title.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)) {
			const word = match[0];
			const normalized = word.toLocaleLowerCase();
			if (word.length < 2 || fillerWords[normalized] || seen.has(normalized)) continue;
			seen.add(normalized);
			keywords.push(word);
			if (keywords.length === 10) return `${date} · ${keywords.join(", ")}`;
		}
	}
	return keywords.length ? `${date} · ${keywords.join(", ")}` : date;
}

export const digestRouter = router({
	list: protectedProcedure.query(async ({ ctx }) => {
		const digests = await ctx.db
			.selectFrom("digest as d")
			.innerJoin("interest_profile as p", "p.id", "d.profile_id")
			.leftJoin("digest_cluster as dc", "dc.digest_id", "d.id")
			.select([
				"d.id",
				"d.run_id",
				"d.created_at",
				"p.name as profile_name",
				sql<string | null>`group_concat(dc.title, ' ' ORDER BY dc.id)`.as("cluster_titles"),
			])
			.where("p.user_id", "=", ctx.user.id)
			.where("d.user_id", "=", ctx.user.id)
			.groupBy(["d.id", "d.run_id", "d.created_at", "p.name"])
			.orderBy("d.created_at", "desc")
			.execute();
		return digests.map(({ cluster_titles, ...digest }) => ({
			...digest,
			name: digestName(digest.created_at, cluster_titles ? [cluster_titles] : []),
		}));
	}),

	getById: protectedProcedure
		.input(z.object({ id: z.number().int() }))
		.query(async ({ ctx, input }) => {
			const digest = await ctx.db
				.selectFrom("digest as d")
				.innerJoin("interest_profile as p", "p.id", "d.profile_id")
				.select([
					"d.id",
					"d.run_id",
					"d.key_takeaways",
					"d.why_it_matters",
					"d.key_quotes",
					"d.created_at",
					"p.name as profile_name",
				])
				.where("d.id", "=", input.id)
				.where("p.user_id", "=", ctx.user.id)
				.where("d.user_id", "=", ctx.user.id)
				.executeTakeFirst();

			if (!digest) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: `Digest #${input.id} not found`,
				});
			}

			const digestClusters = await ctx.db
				.selectFrom("digest_cluster")
				.selectAll()
				.where("digest_id", "=", digest.id)
				.orderBy("id")
				.execute();

			const citations = await ctx.db
				.selectFrom("citation")
				.innerJoin("article", "article.id", "citation.article_id")
				.select([
					"citation.id as id",
					"citation.digest_id as digest_id",
					"citation.digest_cluster_id as digest_cluster_id",
					"citation.article_id as article_id",
					"citation.citation_key as citation_key",
					"article.title as article_title",
					"article.url as article_url",
					"article.author as article_author",
					"article.publish_date as article_publish_date",
				])
				.where("citation.digest_id", "=", digest.id)
				.execute();

			return {
				name: digestName(
					digest.created_at,
					digestClusters.map((cluster) => cluster.title),
				),
				...digest,
				key_takeaways: JSON.parse(digest.key_takeaways || "[]"),
				key_quotes: JSON.parse(digest.key_quotes || "[]"),
				clusters: digestClusters.map((dc) => ({
					...dc,
					perspectives: JSON.parse(dc.perspectives || "[]"),
					timeline: JSON.parse(dc.timeline || "[]"),
				})),
				citations,
			};
		}),
});
