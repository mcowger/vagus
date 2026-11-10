import { z } from "zod";
import { sql } from "kysely";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, router } from "../trpc";
import { rankTitleKeywords } from "../../synthesis/title-keywords";

// Digests assembled before topics existed store "[]"; rank their story titles instead.
function digestTopics(storedTopics: string, titles: string[]): string[] {
	const topics: string[] = JSON.parse(storedTopics || "[]");
	return topics.length > 0 ? topics : rankTitleKeywords(titles);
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
				"d.topics",
				"p.name as profile_name",
				// U+001F keeps titles separable; it never appears in generated headlines.
				sql<string | null>`group_concat(dc.title, char(31) ORDER BY dc.id)`.as("cluster_titles"),
			])
			.where("p.user_id", "=", ctx.user.id)
			.where("d.user_id", "=", ctx.user.id)
			.groupBy(["d.id", "d.run_id", "d.created_at", "d.topics", "p.name"])
			.orderBy("d.created_at", "desc")
			.execute();
		return digests.map(({ cluster_titles, topics, ...digest }) => ({
			...digest,
			topics: digestTopics(topics, cluster_titles ? cluster_titles.split("\u001f") : []),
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
					"d.topics",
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
				...digest,
				topics: digestTopics(
					digest.topics,
					digestClusters.map((cluster) => cluster.title),
				),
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
