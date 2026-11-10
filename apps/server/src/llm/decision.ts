import { noul, TypeSafeClient } from "@typesafe-ai/sdk";
import type { Kysely } from "kysely";
import { getDb, type Database } from "../db";
import { log as logger } from "../log";
import { getTaskModel } from "./index";

// Jev list price: $0.042 per million input tokens; output tokens are free.
const JEV_INPUT_COST_PER_TOKEN = 0.042 / 1_000_000;

/**
 * Bun marks a body as used once a reader is released, which breaks the SDK's
 * clone-and-drain buffering (`ERR_BODY_ALREADY_USED`). Buffer the body here and
 * serve `text()` from memory.
 */
class BufferedResponse extends Response {
	readonly #text: string;
	constructor(text: string, init: ResponseInit) {
		super(text, init);
		this.#text = text;
	}
	override text(): Promise<string> {
		return Promise.resolve(this.#text);
	}
}

async function bufferedFetch(input: string, init?: RequestInit): Promise<Response> {
	const response = await fetch(input, init);
	return new BufferedResponse(await response.text(), {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
}

/**
 * Ask the task's decision model (TypeSafe Jev) a yes/no question about `state`.
 * Returns the probability of "yes". The provider's `baseUrl` may point at the
 * TypeSafe API or an OpenAI-style gateway root (a trailing `/v1` is dropped,
 * since the SDK adds it).
 */
export async function generateDecision(
	taskName: string,
	request: { state: string; question: string },
	options?: { runId?: number; db?: Kysely<Database> },
): Promise<number> {
	const db = getDb(options?.db);
	const config = await getTaskModel(taskName, db);
	const pConfig = await db
		.selectFrom("provider_config")
		.selectAll()
		.where("provider", "=", config.provider)
		.executeTakeFirst();
	if (!pConfig || !pConfig.enabled) {
		throw new Error(`No enabled provider configured for task ${taskName}`);
	}
	if (!pConfig.api_key) throw new Error(`Missing API key for decision task ${taskName}`);

	let baseURL: string | undefined;
	if (pConfig.config) {
		try {
			const parsed = JSON.parse(pConfig.config) as { baseUrl?: unknown };
			if (typeof parsed.baseUrl === "string")
				baseURL = parsed.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
		} catch {}
	}

	const client = new TypeSafeClient({
		apiKey: pConfig.api_key,
		baseURL,
		defaultModel: config.modelName,
		fetch: bufferedFetch,
		// OpenAI-style gateways (e.g. Plexus) reject zstd request bodies with a 400.
		compression: false,
	});
	const result = await client.systemOne({
		state: request.state,
		questions: { answer: noul(request.question) },
	});

	const inputTokens = result.usage.input_tokens ?? 0;
	try {
		await db
			.insertInto("llm_usage")
			.values({
				run_id: options?.runId ?? null,
				task_name: taskName,
				provider: config.provider,
				model_name: config.modelName,
				prompt_tokens: inputTokens,
				completion_tokens: result.usage.output_tokens ?? 0,
				estimated_cost: inputTokens * JEV_INPUT_COST_PER_TOKEN,
			})
			.execute();
	} catch (err) {
		logger.warn("Failed to record decision usage", { err });
	}

	return result.answers.answer.noul;
}
