import type { Kysely, Selectable } from "kysely";
import type { ArticleTable, ClusterArticleTable, ClusterTable, Database } from "../db/schema";
import { deserializeFloat32 } from "../embeddings/types";
import { cosineSimilarity } from "../embeddings/types";
import { generateDecision } from "../llm/decision";
import { getPromptTemplates, renderPrompt } from "../prompts/defaults";
import { getArticleEligibilitySettings, isEligibleArticle } from "../pipeline/article-eligibility";
import { log } from "../log";

export interface ClusterRunOptions {
	threshold?: number;
	llmMergeEnabled?: boolean;
	mergeMinSimilarity?: number;
	mergeMaxCandidates?: number;
	inputFromArticleId?: number;
	inputThroughArticleId?: number;
}

export interface ClusterRunResult {
	clusters: Selectable<ClusterTable>[];
	clusterArticles: Selectable<ClusterArticleTable>[];
}

export function tokenizeTitle(title: string): Set<string> {
	if (!title) return new Set();
	const tokens = title
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((t) => t.length > 0);
	return new Set(tokens);
}

export function computeJaccardSimilarity(setA: Set<string>, setB: Set<string>): number {
	if (setA.size === 0 || setB.size === 0) return 0.0;
	let intersection = 0;
	for (const token of setA) {
		if (setB.has(token)) {
			intersection++;
		}
	}
	const union = setA.size + setB.size - intersection;
	if (union === 0) return 0.0;
	return intersection / union;
}

export function selectPrimaryArticle<
	T extends { id: number; publish_date: string | null; content: string | null },
>(articles: T[]): T {
	if (articles.length === 0) {
		throw new Error("Cannot select primary article from empty array");
	}

	const sorted = [...articles].sort((a, b) => {
		// 1. Earliest publish date
		if (a.publish_date && b.publish_date) {
			const timeA = new Date(a.publish_date).getTime();
			const timeB = new Date(b.publish_date).getTime();
			if (!isNaN(timeA) && !isNaN(timeB) && timeA !== timeB) {
				return timeA - timeB;
			}
		} else if (a.publish_date && !b.publish_date) {
			return -1;
		} else if (!a.publish_date && b.publish_date) {
			return 1;
		}

		// 2. Longest content
		const lenA = a.content ? a.content.length : 0;
		const lenB = b.content ? b.content.length : 0;
		if (lenA !== lenB) {
			return lenB - lenA; // descending content length
		}

		// 3. Fallback to smallest ID for deterministic tie-breaking
		return a.id - b.id;
	});

	return sorted[0];
}

const DEFAULT_MERGE_MIN_SIMILARITY = 0.45;
const DEFAULT_MERGE_MAX_CANDIDATES = 12;
// Groups this close are merge candidates even without shared names.
const STRONG_MERGE_SIMILARITY = 0.7;
const MIN_SHARED_NAMES = 2;
const MERGE_PROMPT_ARTICLES_PER_GROUP = 6;
// Minimum decision-model probability that two groups report the same story.
const MERGE_DECISION_THRESHOLD = 0.8;
const PROFILE_CONTEXT_LOOKBACK_MS = 48 * 60 * 60 * 1000;
const NAME_STOP_WORDS = new Set([
	"after",
	"ai",
	"america",
	"ap",
	"are",
	"bbc",
	"ceo",
	"china",
	"chinese",
	"cnn",
	"could",
	"deal",
	"election",
	"everything",
	"exclusive",
	"here",
	"how",
	"latest",
	"live",
	"most",
	"new",
	"news",
	"red",
	"results",
	"reuters",
	"says",
	"the",
	"they",
	"today",
	"us",
	"war",
	"was",
	"watch",
	"week",
	"what",
	"when",
	"why",
	"with",
]);

function articleSimilarity(
	left: { embedding: Float32Array | null; title: string },
	right: { embedding: Float32Array | null; title: string },
): number {
	if (left.embedding && right.embedding) return cosineSimilarity(left.embedding, right.embedding);
	return computeJaccardSimilarity(tokenizeTitle(left.title), tokenizeTitle(right.title));
}

function titleNames(title: string): Set<string> {
	const names = title.match(/\b(?:[A-Z][a-z]{2,}|[A-Z]{2,})\b/g) ?? [];
	return new Set(
		names.map((name) => name.toLowerCase()).filter((name) => !NAME_STOP_WORDS.has(name)),
	);
}

/** Names appearing in at least half of a group's titles (or twice, for large groups). */
function dominantNames(group: { title: string }[]): Set<string> {
	const counts = new Map<string, number>();
	for (const article of group)
		for (const name of titleNames(article.title)) counts.set(name, (counts.get(name) ?? 0) + 1);
	return new Set(
		[...counts]
			.filter(([, count]) => count * 2 >= group.length || count >= 2)
			.map(([name]) => name),
	);
}

function centroid(group: { embedding: Float32Array | null }[]): Float32Array | null {
	const vectors = group.flatMap((article) => (article.embedding ? [article.embedding] : []));
	if (vectors.length === 0) return null;
	const mean = new Float32Array(vectors[0].length);
	for (const vector of vectors)
		for (let index = 0; index < mean.length; index++) mean[index] += vector[index] / vectors.length;
	return mean;
}

function mergePrompt<T extends { id: number; title: string; stage_a_bullet: string | null }>(
	left: T[],
	right: T[],
): string {
	return [
		...left.slice(0, MERGE_PROMPT_ARTICLES_PER_GROUP),
		...right.slice(0, MERGE_PROMPT_ARTICLES_PER_GROUP),
	]
		.map((article) => `[art_${article.id}] ${article.title}\n${article.stage_a_bullet ?? ""}`)
		.join("\n\n");
}

function semanticGroups<T extends { embedding: Float32Array | null; title: string }>(
	articles: T[],
	threshold: number,
): T[][] {
	const groups: T[][] = [];
	for (const article of articles) {
		const group = groups.find((candidate) =>
			candidate.every((member) => articleSimilarity(article, member) >= threshold),
		);
		if (group) group.push(article);
		else groups.push([article]);
	}
	return groups;
}

export async function clusterRunArticles(
	db: Kysely<Database>,
	runId: number,
	options?: ClusterRunOptions,
): Promise<ClusterRunResult> {
	const threshold = options?.threshold ?? 0.8;
	const llmMergeEnabled = options?.llmMergeEnabled ?? false;
	const mergeMinSimilarity = options?.mergeMinSimilarity ?? DEFAULT_MERGE_MIN_SIMILARITY;
	const mergeMaxCandidates = options?.mergeMaxCandidates ?? DEFAULT_MERGE_MAX_CANDIDATES;
	const eligibilitySettings = await getArticleEligibilitySettings(db);

	const runRow = await db.selectFrom("run").selectAll().where("id", "=", runId).executeTakeFirst();

	const runKind = (runRow as any)?.kind;
	const fromArticleId =
		options?.inputFromArticleId ?? (runRow as any)?.input_from_article_id ?? null;
	const throughArticleId =
		options?.inputThroughArticleId ?? (runRow as any)?.input_through_article_id ?? null;

	let articleRows: Selectable<ArticleTable>[];

	if (runKind === "profile" || fromArticleId !== null) {
		const fromId = fromArticleId ?? 0;
		const throughId = throughArticleId;
		const runStartedAt = runRow?.started_at ? new Date(runRow.started_at).getTime() : Date.now();
		const contextCutoff = runStartedAt - PROFILE_CONTEXT_LOOKBACK_MS;

		const embeddedArticles = (await db
			.selectFrom("article as a")
			.innerJoin("article_embedding as ae", "ae.article_id", "a.id")
			.selectAll("a")
			.groupBy("a.id")
			.execute()) as Selectable<ArticleTable>[];

		articleRows = embeddedArticles.filter((article) => {
			const isNew =
				article.id > fromId &&
				(throughId === null || throughId === undefined || article.id <= throughId);
			const isContext =
				article.id <= fromId && new Date(article.created_at).getTime() >= contextCutoff;
			if (!isNew && !isContext) return false;
			return isEligibleArticle(article, eligibilitySettings);
		});
	} else {
		articleRows = (await db.selectFrom("article").selectAll().execute()).filter((article) =>
			isEligibleArticle(article, eligibilitySettings),
		);
	}

	if (articleRows.length === 0) {
		return { clusters: [], clusterArticles: [] };
	}

	const articleIds = articleRows.map((a) => a.id);
	const embeddingRows = await db
		.selectFrom("article_embedding")
		.selectAll()
		.where("article_id", "in", articleIds)
		.execute();

	const embeddingMap = new Map<number, Float32Array>();
	for (const row of embeddingRows) {
		try {
			const vec = deserializeFloat32(row.embedding);
			embeddingMap.set(row.article_id, vec);
		} catch {
			// ignore malformed embeddings
		}
	}

	const articlesWithParsed = articleRows.map((art) => {
		const vec = embeddingMap.get(art.id) ?? null;
		return {
			...art,
			embedding: vec,
		};
	});

	// Stage 1: tight groups of near-duplicate coverage.
	let groups = semanticGroups(articlesWithParsed, threshold);

	// Stage 2: merge groups covering the same story. Coverage of one event uses varied
	// headlines, so candidates are close centroids, or looser centroids that share several
	// dominant names (e.g. "nvidia" + "huang"). Pairs below `threshold` need LLM confirmation.
	const groupCentroids = groups.map(centroid);
	const groupNames = groups.map(dominantNames);
	const candidates: { left: number; right: number; similarity: number; shared: string[] }[] = [];
	for (let left = 0; left < groups.length; left++) {
		for (let right = left + 1; right < groups.length; right++) {
			const leftCentroid = groupCentroids[left];
			const rightCentroid = groupCentroids[right];
			const similarity =
				leftCentroid && rightCentroid
					? cosineSimilarity(leftCentroid, rightCentroid)
					: articleSimilarity(groups[left][0], groups[right][0]);
			if (similarity < mergeMinSimilarity) continue;
			const shared = [...groupNames[left]].filter((name) => groupNames[right].has(name));
			if (similarity >= STRONG_MERGE_SIMILARITY || shared.length >= MIN_SHARED_NAMES)
				candidates.push({ left, right, similarity, shared });
		}
	}
	candidates.sort((a, b) => b.similarity - a.similarity);

	const candidateCounts = new Array<number>(groups.length).fill(0);
	const owner = groups.map((_, index) => index);
	const findOwner = (index: number): number => {
		while (owner[index] !== index) index = owner[index] = owner[owner[index]];
		return index;
	};
	const prompts = llmMergeEnabled ? await getPromptTemplates(db, "event_identity_merge") : null;
	let llmChecks = 0;
	let merges = 0;
	for (const { left, right, similarity, shared } of candidates) {
		if (candidateCounts[left] >= mergeMaxCandidates || candidateCounts[right] >= mergeMaxCandidates)
			continue;
		candidateCounts[left]++;
		candidateCounts[right]++;
		const leftOwner = findOwner(left);
		const rightOwner = findOwner(right);
		if (leftOwner === rightOwner) continue;
		let accepted = similarity >= threshold;
		if (!accepted && prompts) {
			llmChecks++;
			const probability = await generateDecision(
				"event_identity_merge",
				{
					question: prompts.systemPrompt,
					state: renderPrompt(prompts.userPromptTemplate, {
						topic: shared.join(", ") || groups[leftOwner][0].title,
						articles: mergePrompt(groups[leftOwner], groups[rightOwner]),
					}),
				},
				{ db, runId },
			);
			accepted = probability >= MERGE_DECISION_THRESHOLD;
		}
		if (!accepted) continue;
		groups[leftOwner].push(...groups[rightOwner]);
		groups[rightOwner] = [];
		owner[rightOwner] = leftOwner;
		merges++;
	}
	groups = groups.filter((group) => group.length > 0);
	log.info("Merged story groups", { runId, candidates: candidates.length, llmChecks, merges });

	if (runKind === "profile" || fromArticleId !== null) {
		const fromId = fromArticleId ?? 0;
		groups = groups.filter((group) => group.some((art) => art.id > fromId));
	}

	// Write clusters and cluster_articles to DB in a transaction
	return await db.transaction().execute(async (trx) => {
		// Clean up existing clusters for this runId for idempotency
		await trx.deleteFrom("cluster").where("run_id", "=", runId).execute();

		const createdClusters: Selectable<ClusterTable>[] = [];
		const createdClusterArticles: Selectable<ClusterArticleTable>[] = [];

		for (const group of groups) {
			const primary = selectPrimaryArticle(group);

			const clusterRow = await trx
				.insertInto("cluster")
				.values({
					run_id: runId,
					primary_article_id: primary.id,
					summary_title: primary.title,
				})
				.returningAll()
				.executeTakeFirstOrThrow();

			createdClusters.push(clusterRow);

			for (const art of group) {
				const isPrimary = art.id === primary.id ? 1 : 0;
				const caRow = await trx
					.insertInto("cluster_article")
					.values({
						cluster_id: clusterRow.id,
						article_id: art.id,
						is_primary: isPrimary,
					})
					.returningAll()
					.executeTakeFirstOrThrow();

				createdClusterArticles.push(caRow);
			}
		}

		return {
			clusters: createdClusters,
			clusterArticles: createdClusterArticles,
		};
	});
}
