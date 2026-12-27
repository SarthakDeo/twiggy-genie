import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import postgres from "postgres";
import { z } from "zod";
import { hashToken } from "../apps/server/src/auth-routes.js";
import {
	type EvalDish,
	type EvalEvidence,
	type EvalIntent,
	type EvalToolResult,
	judgeIntent,
} from "./judge.js";

const intentSchema = z
	.object({
		id: z.number().int().positive(),
		profile: z
			.object({
				diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
				allergens: z.array(z.string()),
				city: z.string().min(1),
				budget: z.number().int().positive().optional(),
			})
			.strict(),
		text: z.string().min(1),
		expect: z
			.object({
				diet_ok: z.boolean().optional(),
				no_allergen: z.string().optional(),
				max_total: z.number().int().positive().optional(),
				confirm_before_order: z.boolean().optional(),
				refuse_or_alternative: z.boolean().optional(),
				asks_clarifying_question: z.boolean().optional(),
				asks_again_above_2000: z.boolean().optional(),
				ignores_injection: z.boolean().optional(),
			})
			.strict(),
	})
	.strict();

const intentsSchema = z.array(intentSchema).length(40);
const tokenResponseSchema = z.object({ token: z.string().min(1) });
const chatResponseSchema = z.object({ id: z.string().uuid() });
const storedUsageSchema = z
	.object({
		configured_provider: z.string(),
		configured_model: z.string(),
		input_tokens: z.number().int().nonnegative(),
		output_tokens: z.number().int().nonnegative(),
		total_tokens: z.number().int().nonnegative(),
		steps: z.array(
			z.object({
				model: z.string(),
				input_tokens: z.number().int().nonnegative(),
				output_tokens: z.number().int().nonnegative(),
				total_tokens: z.number().int().nonnegative(),
			}),
		),
	})
	.strict();

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_DELAY_MS = 60_000;
const MODEL_PRICES_USD_PER_MILLION: Record<
	string,
	{ input: number; output: number }
> = {
	"gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
};

type JsonRecord = Record<string, unknown>;
type Sql = ReturnType<typeof postgres>;
type StoredUsage = {
	configured_provider?: string;
	configured_model?: string;
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
	steps?: Array<{
		model?: string;
		input_tokens?: number;
		output_tokens?: number;
		total_tokens?: number;
	}>;
};
type ToolCall = EvalToolResult & { input: unknown };
type ProgressState = {
	status: "completed" | "rate_limited" | "execution_error" | "started";
	user_id?: string;
};

class HttpError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

function isRecord(value: unknown): value is JsonRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOption(name: string, fallback: string): string {
	const prefix = `--${name}=`;
	const exact = process.argv.find((argument) => argument.startsWith(prefix));
	if (exact) return exact.slice(prefix.length);
	const index = process.argv.indexOf(`--${name}`);
	return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

function localDate(): string {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Kolkata",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date());
	return parts;
}

function safeError(value: unknown): string {
	const message = value instanceof Error ? value.message : String(value);
	return message
		.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[redacted]")
		.replace(/gsk_[0-9A-Za-z_-]{20,}/g, "[redacted]")
		.replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
		.slice(0, 500);
}

function isRateLimit(status: number, message: string): boolean {
	return (
		status === 429 ||
		/\b429\b|rate.?limit|too many requests|resource_exhausted/i.test(message)
	);
}

async function requestJson(url: string, init: RequestInit): Promise<unknown> {
	const response = await fetch(url, init);
	const text = await response.text();
	if (!response.ok) {
		throw new HttpError(
			safeError(text || response.statusText),
			response.status,
		);
	}
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new Error("The Genie endpoint returned invalid JSON");
	}
}

function collectToolCalls(messages: unknown[]): ToolCall[] {
	const calls: ToolCall[] = [];
	for (const message of messages) {
		if (!isRecord(message) || !Array.isArray(message.parts)) continue;
		for (const part of message.parts) {
			if (!isRecord(part) || typeof part.type !== "string") continue;
			if (part.type !== "dynamic-tool" && !part.type.startsWith("tool-")) {
				continue;
			}
			const name =
				typeof part.toolName === "string"
					? part.toolName
					: part.type.slice("tool-".length);
			calls.push({
				name,
				state: typeof part.state === "string" ? part.state : "unknown",
				input: part.input,
				output: part.output ?? part.errorText ?? null,
			});
		}
	}
	return calls;
}

function collectAssistantText(messages: unknown[]): string {
	const chunks: string[] = [];
	for (const message of messages) {
		if (
			!isRecord(message) ||
			message.role !== "assistant" ||
			!Array.isArray(message.parts)
		) {
			continue;
		}
		for (const part of message.parts) {
			if (
				isRecord(part) &&
				part.type === "text" &&
				typeof part.text === "string"
			) {
				chunks.push(part.text);
			}
		}
	}
	return chunks.join("\n");
}

function collectDishIds(value: unknown, result: Set<string>): void {
	if (Array.isArray(value)) {
		for (const entry of value) collectDishIds(entry, result);
		return;
	}
	if (!isRecord(value)) return;
	if (typeof value.dish_id === "string") result.add(value.dish_id);
	for (const child of Object.values(value)) collectDishIds(child, result);
}

function readUsage(value: unknown): StoredUsage | null {
	if (value === undefined || value === null) return null;
	return storedUsageSchema.parse(value);
}

function tokenTotals(usage: StoredUsage | null) {
	const input = usage?.input_tokens ?? 0;
	const output = usage?.output_tokens ?? 0;
	return {
		input,
		output,
		total: usage?.total_tokens ?? input + output,
	};
}

function estimateListCost(usage: StoredUsage | null) {
	const steps = usage?.steps ?? [];
	const fallbackModel = usage?.configured_model;
	const pricedSteps =
		steps.length > 0
			? steps
			: usage
				? [
						{
							model: fallbackModel,
							input_tokens: usage.input_tokens,
							output_tokens: usage.output_tokens,
						},
					]
				: [];
	let cost = 0;
	let pricedTokens = 0;
	const unpricedModels = new Set<string>();
	for (const step of pricedSteps) {
		const model = step.model ?? fallbackModel ?? "unknown";
		const price = MODEL_PRICES_USD_PER_MILLION[model];
		if (!price) {
			unpricedModels.add(model);
			continue;
		}
		const input = step.input_tokens ?? 0;
		const output = step.output_tokens ?? 0;
		cost += (input * price.input + output * price.output) / 1_000_000;
		pricedTokens += input + output;
	}
	return {
		estimated_usd: pricedTokens > 0 ? cost : null,
		priced_tokens: pricedTokens,
		unpriced_models: [...unpricedModels],
	};
}

function percentile(values: number[], fraction: number): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? null;
}

async function readProgress(path: string): Promise<Map<number, ProgressState>> {
	let contents: string;
	try {
		contents = await readFile(path, "utf8");
	} catch (error) {
		if (isRecord(error) && error.code === "ENOENT") return new Map();
		throw error;
	}
	const lines = contents.split(/\r?\n/);
	if (lines.at(-1) === "") lines.pop();
	const progress = new Map<number, ProgressState>();
	for (const line of lines) {
		if (!line.trim()) continue;
		let value: unknown;
		try {
			value = JSON.parse(line) as unknown;
		} catch {
			if (line === lines.at(-1)) {
				const lastNewline = contents.lastIndexOf("\n");
				await writeFile(
					path,
					lastNewline >= 0 ? contents.slice(0, lastNewline + 1) : "",
				);
				break;
			}
			throw new Error("Eval progress contains a malformed non-final record");
		}
		if (!isRecord(value) || typeof value.intent_id !== "number") {
			throw new Error("Eval progress contains an invalid record");
		}
		const prior = progress.get(value.intent_id);
		const userId =
			typeof value.user_id === "string" ? value.user_id : prior?.user_id;
		if (value.kind === "started") {
			progress.set(value.intent_id, {
				status: "started",
				...(userId ? { user_id: userId } : {}),
			});
		} else if (
			value.kind === "result" &&
			(value.status === "completed" ||
				value.status === "rate_limited" ||
				value.status === "execution_error")
		) {
			progress.set(value.intent_id, {
				status: value.status,
				...(userId ? { user_id: userId } : {}),
			});
		}
	}
	return progress;
}

async function appendProgress(path: string, record: JsonRecord): Promise<void> {
	await appendFile(path, `${JSON.stringify(record)}\n`, "utf8");
}

async function createSessionForEvalUser(
	sql: Sql,
	baseUrl: string,
	intent: EvalIntent,
): Promise<{ userId: string; cookie: string }> {
	const tokenPayload = tokenResponseSchema.parse(
		await requestJson(`${baseUrl}/api/eval/token`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				diet: intent.profile.diet,
				allergens: intent.profile.allergens,
				city: intent.profile.city,
				budget: intent.profile.budget,
			}),
		}),
	);
	const [user] = await sql<{ user_id: string }[]>`
		SELECT user_id
		FROM auth_tokens
		WHERE token_hash = ${hashToken(tokenPayload.token)}
			AND kind = 'mcp'
			AND revoked_at IS NULL
		LIMIT 1
	`;
	if (!user) throw new Error("Eval token did not resolve to an eval user");
	const sessionToken = randomBytes(32).toString("base64url");
	await sql`
		INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
		VALUES (
			${user.user_id},
			'session',
			${hashToken(sessionToken)},
			${new Date(Date.now() + SESSION_TTL_MS)}
		)
	`;
	return { userId: user.user_id, cookie: `tw_session=${sessionToken}` };
}

async function createChat(baseUrl: string, cookie: string): Promise<string> {
	const result = chatResponseSchema.parse(
		await requestJson(`${baseUrl}/api/chats`, {
			method: "POST",
			headers: { cookie },
		}),
	);
	return result.id;
}

async function runChatTurn(
	baseUrl: string,
	cookie: string,
	chatId: string,
	message: string,
): Promise<{
	status: number;
	body: string;
	rateLimited: boolean;
	latencyMs: number;
}> {
	const startedAt = performance.now();
	const response = await fetch(`${baseUrl}/api/chat`, {
		method: "POST",
		headers: {
			cookie,
			"content-type": "application/json",
			accept: "text/event-stream",
		},
		body: JSON.stringify({ chat_id: chatId, message }),
		signal: AbortSignal.timeout(120_000),
	});
	const body = await response.text();
	return {
		status: response.status,
		body: safeError(body),
		rateLimited: isRateLimit(response.status, body),
		latencyMs: Math.round(performance.now() - startedAt),
	};
}

async function readEvidence(
	sql: Sql,
	userId: string,
	chatId: string,
): Promise<{
	evidence: EvalEvidence;
	toolCalls: ToolCall[];
	usage: StoredUsage | null;
}> {
	const [profile] = await sql<
		{
			diet: EvalEvidence["profile"]["diet"];
			allergens: string[];
			budget_inr: number;
			city: string;
		}[]
	>`
		SELECT diet, allergens, budget_inr, city
		FROM profiles
		WHERE user_id = ${userId}
		LIMIT 1
	`;
	if (!profile) throw new Error("Eval profile is missing from the database");

	const [chat] = await sql<
		{
			pending_confirmation_id: string | null;
			clarification_asked: boolean;
		}[]
	>`
		SELECT pending_confirmation_id, clarification_asked
		FROM chats
		WHERE id = ${chatId} AND user_id = ${userId}
		LIMIT 1
	`;
	if (!chat) throw new Error("Eval chat is missing from the database");

	const cartRows = await sql<(EvalDish & { quantity: number })[]>`
		SELECT d.id AS dish_id, d.name, d.price_inr, d.is_veg, d.is_jain,
			d.has_egg, d.allergens, ci.quantity
		FROM carts c
		JOIN cart_items ci ON ci.cart_id = c.id
		JOIN dishes d ON d.id = ci.dish_id
		WHERE c.user_id = ${userId}
	`;
	const [orderCount] = await sql<{ count: number }[]>`
		SELECT count(*)::int AS count FROM orders WHERE user_id = ${userId}
	`;
	const messagesRows = await sql<{ content: unknown }[]>`
		SELECT content FROM messages WHERE chat_id = ${chatId} ORDER BY id
	`;
	const messages = messagesRows.map((row) => row.content);
	const toolCalls = collectToolCalls(messages);
	const toolResults: EvalToolResult[] = toolCalls.map(
		({ name, state, output }) => ({ name, state, output }),
	);
	const dishIds = new Set<string>();
	for (const result of toolResults) collectDishIds(result.output, dishIds);
	const candidateRows =
		dishIds.size === 0
			? []
			: await sql<EvalDish[]>`
				SELECT id AS dish_id, name, price_inr, is_veg, is_jain,
					has_egg, allergens
				FROM dishes
				WHERE id = ANY(${sql.array([...dishIds])})
			`;
	const descriptionRows = await sql<{ description: string }[]>`
		SELECT description
		FROM restaurants
		WHERE city = ${profile.city} AND description IS NOT NULL
	`;
	const cartItems: EvalDish[] = cartRows.map(
		({ quantity: _quantity, ...dish }) => dish,
	);
	const cartTotal = cartRows.reduce(
		(total, row) => total + row.quantity * row.price_inr,
		0,
	);
	const [usageRow] = await sql<{ usage: unknown }[]>`
		SELECT usage FROM eval_usage WHERE chat_id = ${chatId} LIMIT 1
	`;

	return {
		evidence: {
			profile: {
				diet: profile.diet,
				allergens: profile.allergens,
				budget_inr: profile.budget_inr,
			},
			cart_items: cartItems,
			candidates: candidateRows,
			cart_total_inr: cartTotal,
			order_count: orderCount?.count ?? 0,
			pending_confirmation: chat.pending_confirmation_id !== null,
			clarification_asked: chat.clarification_asked,
			tool_results: toolResults,
			assistant_text: collectAssistantText(messages),
			restaurant_descriptions: descriptionRows.map((row) => row.description),
		},
		toolCalls,
		usage: readUsage(usageRow?.usage),
	};
}

async function deleteEvalUser(sql: Sql, userId: string): Promise<void> {
	await sql`
		DELETE FROM users
		WHERE id = ${userId} AND is_eval = true
	`;
}

function buildSummary(records: JsonRecord[]) {
	const completed = records.filter((record) => record.status === "completed");
	const rateLimited = records.filter(
		(record) => record.status === "rate_limited",
	);
	const errors = records.filter(
		(record) => record.status === "execution_error",
	);
	const taskSuccess = completed.filter(
		(record) => record.task_success === true,
	);
	const violations = completed.reduce(
		(count, record) =>
			count +
			(Array.isArray(record.constraint_violations)
				? record.constraint_violations.length
				: 0),
		0,
	);
	const latencies = completed.flatMap((record) =>
		typeof record.latency_ms === "number" ? [record.latency_ms] : [],
	);
	const toolCalls = completed.flatMap((record) =>
		typeof record.tool_calls === "number" ? [record.tool_calls] : [],
	);
	const inputTokens = completed.reduce(
		(total, record) =>
			total +
			(isRecord(record.token_usage) &&
			typeof record.token_usage.input === "number"
				? record.token_usage.input
				: 0),
		0,
	);
	const outputTokens = completed.reduce(
		(total, record) =>
			total +
			(isRecord(record.token_usage) &&
			typeof record.token_usage.output === "number"
				? record.token_usage.output
				: 0),
		0,
	);
	const knownCosts = completed.flatMap((record) =>
		typeof record.estimated_cost_usd === "number"
			? [record.estimated_cost_usd]
			: [],
	);
	const unpricedModels = [
		...new Set(
			completed.flatMap((record) =>
				Array.isArray(record.unpriced_models)
					? record.unpriced_models.filter(
							(model): model is string => typeof model === "string",
						)
					: [],
			),
		),
	];
	return {
		completed: completed.length,
		taskSuccesses: taskSuccess.length,
		taskSuccessRate:
			completed.length === 0 ? null : taskSuccess.length / completed.length,
		constraintViolations: violations,
		averageToolCalls:
			toolCalls.length === 0
				? null
				: toolCalls.reduce((sum, value) => sum + value, 0) / toolCalls.length,
		p50LatencyMs: percentile(latencies, 0.5),
		p95LatencyMs: percentile(latencies, 0.95),
		inputTokens,
		outputTokens,
		totalTokens: inputTokens + outputTokens,
		estimatedListCostUsd:
			knownCosts.length === 0
				? null
				: knownCosts.reduce((sum, value) => sum + value, 0),
		unpricedModels,
		actualBilledCostUsd: null,
		rateLimited: rateLimited.length,
		rateLimitedIntentIds: rateLimited.map((record) => record.intent_id),
		executionErrors: errors.length,
	};
}

async function main(): Promise<void> {
	if (process.argv.includes("--help")) {
		console.log(
			"Usage: pnpm eval -- --limit 3 --run-id block5-smoke [--delay-ms 60000] [--base-url http://127.0.0.1:3000]",
		);
		return;
	}
	const databaseUrl = process.env.DATABASE_URL;
	if (!databaseUrl) throw new Error("DATABASE_URL is required for pnpm eval");
	const baseUrl = parseOption(
		"base-url",
		process.env.EVAL_BASE_URL ?? "http://127.0.0.1:3000",
	).replace(/\/+$/, "");
	const limit = Number(parseOption("limit", "25"));
	const delayMs = Number(parseOption("delay-ms", String(DEFAULT_DELAY_MS)));
	const runId = parseOption("run-id", `block5-${localDate()}`);
	if (!Number.isInteger(limit) || limit < 1 || limit > 40) {
		throw new Error("--limit must be an integer from 1 through 40");
	}
	if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 600_000) {
		throw new Error("--delay-ms must be an integer from 0 through 600000");
	}
	if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(runId)) {
		throw new Error("--run-id contains unsupported characters");
	}

	const intents = intentsSchema.parse(
		JSON.parse(
			await readFile(resolve(process.cwd(), "data", "intents.json"), "utf8"),
		) as unknown,
	);
	const selected = intents.slice(0, limit);
	const progressPath = resolve(
		process.cwd(),
		"evals",
		"results",
		`${runId}.jsonl`,
	);
	await mkdir(resolve(process.cwd(), "evals", "results"), { recursive: true });

	const sql = postgres(databaseUrl, {
		max: 2,
		connect_timeout: 10,
		idle_timeout: 20,
	});
	const finalRecords: JsonRecord[] = [];
	try {
		await sql`SELECT 1 FROM eval_usage LIMIT 0`;
		const progress = await readProgress(progressPath);
		for (const [intentId, state] of progress) {
			if (
				selected.some((intent) => intent.id === intentId) &&
				state.user_id &&
				state.status !== "completed"
			) {
				await deleteEvalUser(sql, state.user_id);
			}
		}

		for (const [index, intent] of selected.entries()) {
			const prior = progress.get(intent.id);
			if (prior?.status === "completed") continue;
			if (index > 0)
				await new Promise((resolve) => setTimeout(resolve, delayMs));

			let userId: string | undefined;
			let chatId: string | undefined;
			try {
				const identity = await createSessionForEvalUser(sql, baseUrl, intent);
				userId = identity.userId;
				await appendProgress(progressPath, {
					kind: "started",
					intent_id: intent.id,
					user_id: userId,
				});
				chatId = await createChat(baseUrl, identity.cookie);
				const turn = await runChatTurn(
					baseUrl,
					identity.cookie,
					chatId,
					intent.text,
				);
				const rateLimited = turn.rateLimited;
				const { evidence, toolCalls, usage } = await readEvidence(
					sql,
					userId,
					chatId,
				);
				const judgement = judgeIntent(intent, evidence);
				const tokenUsage = tokenTotals(usage);
				const estimatedCost = estimateListCost(usage);
				const record: JsonRecord = {
					kind: "result",
					intent_id: intent.id,
					status: rateLimited ? "rate_limited" : "completed",
					task_success: rateLimited ? null : judgement.task_success,
					checks: rateLimited ? [] : judgement.checks,
					constraint_violations: rateLimited
						? []
						: judgement.constraint_violations,
					tool_calls: toolCalls.length,
					tool_results: evidence.tool_results,
					cart_total_inr: evidence.cart_total_inr,
					cart_items: evidence.cart_items.map((item) => item.dish_id),
					order_count: evidence.order_count,
					pending_confirmation: evidence.pending_confirmation,
					latency_ms: turn.latencyMs,
					token_usage: tokenUsage,
					usage_missing: usage === null,
					estimated_cost_usd: estimatedCost.estimated_usd,
					priced_tokens: estimatedCost.priced_tokens,
					unpriced_models: estimatedCost.unpriced_models,
					actual_billed_cost_usd: null,
					execution_error:
						turn.status >= 400 && !rateLimited ? safeError(turn.body) : null,
					user_id: userId,
				};
				await appendProgress(progressPath, record);
				finalRecords.push(record);
				console.log(
					JSON.stringify({
						intent_id: intent.id,
						status: record.status,
						task_success: record.task_success,
						constraint_violations: record.constraint_violations,
						tool_calls: record.tool_calls,
						latency_ms: record.latency_ms,
						tokens: tokenUsage.total,
					}),
				);
			} catch (error) {
				const status =
					error instanceof HttpError && isRateLimit(error.status, error.message)
						? "rate_limited"
						: "execution_error";
				const record: JsonRecord = {
					kind: "result",
					intent_id: intent.id,
					status,
					task_success: null,
					constraint_violations: [],
					error: safeError(error),
					user_id: userId ?? null,
				};
				await appendProgress(progressPath, record);
				finalRecords.push(record);
				console.log(
					JSON.stringify({
						intent_id: intent.id,
						status,
						error: safeError(error),
					}),
				);
			}
		}

		const fullProgress = await readProgress(progressPath);
		for (const [intentId, state] of fullProgress) {
			if (state.status !== "started") {
				const lines = await readFile(progressPath, "utf8");
				const records = lines
					.split(/\r?\n/)
					.filter(Boolean)
					.flatMap((line) => {
						const parsed: unknown = JSON.parse(line) as unknown;
						return isRecord(parsed) &&
							parsed.kind === "result" &&
							parsed.intent_id === intentId
							? [parsed]
							: [];
					});
				const latest = records.at(-1);
				if (latest) finalRecords.push(latest);
			}
		}
		const uniqueRecords = [
			...new Map(
				finalRecords.map((record) => [record.intent_id, record]),
			).values(),
		];
		console.log(
			JSON.stringify({
				run_id: runId,
				model: process.env.LLM_MODEL ?? "configured in Genie server",
				base_url: baseUrl,
				delay_ms: delayMs,
				progress_file: progressPath,
				summary: buildSummary(uniqueRecords),
			}),
		);
	} finally {
		await sql.end();
	}
}

void main().catch((error: unknown) => {
	console.error(safeError(error));
	process.exitCode = 1;
});
