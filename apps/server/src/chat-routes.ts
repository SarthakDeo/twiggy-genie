import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { type CallToolResult, createMCPClient } from "@ai-sdk/mcp";
import {
	convertToModelMessages,
	createUIMessageStream,
	createUIMessageStreamResponse,
	generateId,
	isStepCount,
	streamText,
	tool,
	toUIMessageStream,
	type UIMessage,
	validateUIMessages,
	wrapLanguageModel,
} from "ai";
import { Hono } from "hono";
import type postgres from "postgres";
import { z } from "zod";
import {
	issueGenieToken,
	resolveSessionUser,
	revokeGenieToken,
} from "./auth-routes.js";
import type { AppConfig } from "./config.js";

type Sql = ReturnType<typeof postgres>;
type ChatMessage = UIMessage;

const chatRequestSchema = z
	.object({
		chat_id: z.string().uuid(),
		message: z.string().trim().min(1).max(2000),
	})
	.strict();

const confirmOrderSchema = z.object({}).strict();
const previewInputSchema = z.object({
	confirm_high_value: z.boolean().default(false),
});
const cartViewSchema = z.object({
	cart_id: z.string().uuid(),
	version: z.number().int(),
	restaurant: z
		.object({ id: z.string(), name: z.string(), is_open: z.boolean() })
		.nullable(),
	items: z.array(
		z.object({
			dish_id: z.string(),
			name: z.string(),
			quantity: z.number().int(),
			unit_price_inr: z.number().int(),
			line_total_inr: z.number().int(),
			spice_level: z.number().int().min(0).max(5).nullable(),
			allergens: z.array(z.string()),
		}),
	),
	total_inr: z.number().int(),
	budget_cap_inr: z.number().int(),
	eta_min: z.number().int().nullable(),
});
const safePreviewOutputSchema = z.union([
	z.object({
		status: z.literal("ready"),
		expires_at: z.string(),
		cart: cartViewSchema,
	}),
	z.object({
		status: z.literal("needs_high_value_confirmation"),
		total_inr: z.number().int(),
	}),
	z.object({
		code: z.string(),
		message: z.string(),
		details: z.unknown().optional(),
	}),
]);
const orderOutputSchema = z.union([
	z.object({
		order_id: z.string().uuid(),
		status: z.literal("PLACED"),
		total_inr: z.number().int(),
		eta_at: z.string(),
	}),
	z.object({
		code: z.string(),
		message: z.string(),
		details: z.unknown().optional(),
	}),
]);

const clarification =
	"What kind of food or cuisine would you like? You can also say “surprise me” and I’ll use your saved preferences.";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isExplicitApproval(message: string): boolean {
	const normalized = message
		.trim()
		.toLowerCase()
		.replace(/[.!?]+$/, "")
		.replace(/\s+/g, " ");
	return new Set([
		"yes",
		"yes please",
		"yes, please",
		"yes place the order",
		"yes, place the order",
		"confirm",
		"haan",
		"place it",
	]).has(normalized);
}

export function isVagueFoodRequest(message: string): boolean {
	const normalized = message
		.toLowerCase()
		.replace(/[.!?]+$/, "")
		.replace(/[’']/g, "'")
		.replace(/\s+/g, " ")
		.trim();
	return /^(?:(?:please )?(?:i want|i'd like|can i get|could i get|order|get|find|suggest)(?: me)? )?(?:some )?(?:food|something(?: to eat| [a-z]+)?|a meal|dinner|lunch|breakfast)(?: please)?$/.test(
		normalized,
	);
}

export function isContextlessEditRequest(message: string): boolean {
	const normalized = message
		.toLowerCase()
		.replace(/[.!?]+$/, "")
		.replace(/\s+/g, " ")
		.trim();
	return /^(?:please )?(?:make|change|set|add|remove|delete|swap|replace)\s+(?:it|that|this)(?:\s+(?:(?:to|with|for)\s+)?[\w -]+)?$/.test(
		normalized,
	);
}

export function sanitizePreviewOutput(
	output: Record<string, unknown>,
): Record<string, unknown> {
	const { confirmation_id: _privateId, ...safeOutput } = output;
	return safeOutput;
}

function modelWithFallback(config: AppConfig) {
	const google = createGoogleGenerativeAI();
	const groq = createGroq();
	const useGroq = config.LLM_PROVIDER === "groq";
	const primaryModel = useGroq
		? groq(config.LLM_MODEL)
		: google(config.LLM_MODEL);
	const fallbackModel = useGroq
		? google(config.GOOGLE_MODEL)
		: groq(config.GROQ_MODEL);

	return wrapLanguageModel({
		model: primaryModel,
		middleware: {
			specificationVersion: "v4",
			wrapGenerate: async ({ doGenerate, params }) => {
				try {
					return await doGenerate();
				} catch {
					console.warn("Primary Genie model failed; retrying with fallback.");
					return fallbackModel.doGenerate(params);
				}
			},
			wrapStream: async ({ doStream, params }) => {
				try {
					return await doStream();
				} catch {
					console.warn("Primary Genie model failed; retrying with fallback.");
					return fallbackModel.doStream(params);
				}
			},
		},
	});
}

function toolPayload(result: CallToolResult): Record<string, unknown> {
	if (result.isError) {
		const textPart = Array.isArray(result.content)
			? result.content.find(
					(part: unknown) =>
						isRecord(part) &&
						part.type === "text" &&
						typeof part.text === "string",
				)
			: undefined;
		if (!isRecord(textPart) || typeof textPart.text !== "string") {
			throw new Error("MCP tool returned an error without a message");
		}
		const parsed: unknown = JSON.parse(textPart.text);
		if (!isRecord(parsed)) {
			throw new Error("MCP tool returned an invalid error payload");
		}
		return parsed;
	}

	if (!isRecord(result.structuredContent)) {
		throw new Error("MCP tool did not return structured content");
	}
	return result.structuredContent;
}

function latestHighValueTotal(messages: ChatMessage[]): number | null {
	for (const message of [...messages].reverse()) {
		for (const part of [...message.parts].reverse()) {
			if (!isRecord(part)) {
				continue;
			}
			const partRecord: Record<string, unknown> = part;
			if (typeof partRecord.type !== "string") continue;
			const name =
				partRecord.type === "dynamic-tool" &&
				typeof partRecord.toolName === "string"
					? partRecord.toolName
					: partRecord.type.startsWith("tool-")
						? partRecord.type.slice("tool-".length)
						: "";
			const outputCandidate = partRecord.output;
			if (
				name.endsWith("preview_order") &&
				partRecord.state === "output-available" &&
				isRecord(outputCandidate)
			) {
				return outputCandidate.status === "needs_high_value_confirmation" &&
					typeof outputCandidate.total_inr === "number"
					? outputCandidate.total_inr
					: null;
			}
		}
	}
	return null;
}

async function loadMessages(sql: Sql, chatId: string): Promise<ChatMessage[]> {
	const rows = await sql<{ content: ChatMessage }[]>`
		SELECT content
		FROM messages
		WHERE chat_id = ${chatId}
		ORDER BY id
	`;
	return rows.map((row) => row.content);
}

async function saveMessages(
	sql: Sql,
	chatId: string,
	messages: ChatMessage[],
): Promise<void> {
	await sql.begin(async (transaction) => {
		await transaction`DELETE FROM messages WHERE chat_id = ${chatId}`;
		for (const message of messages) {
			if (message.role !== "user" && message.role !== "assistant") {
				continue;
			}
			await transaction`
				INSERT INTO messages (chat_id, role, content)
				VALUES (${chatId}, ${message.role}, ${transaction.json(JSON.parse(JSON.stringify(message)))})
			`;
		}
	});
}

function textResponse(
	text: string,
	originalMessages: ChatMessage[],
	onFinish: (messages: ChatMessage[]) => Promise<void>,
): Response {
	const messageId = generateId();
	const textId = generateId();
	const assistantMessage: ChatMessage = {
		id: messageId,
		role: "assistant",
		parts: [{ type: "text", text }],
	};
	const stream = createUIMessageStream({
		execute: ({ writer }) => {
			writer.write({ type: "start", messageId });
			writer.write({ type: "text-start", id: textId });
			writer.write({ type: "text-delta", id: textId, delta: text });
			writer.write({ type: "text-end", id: textId });
			writer.write({ type: "finish" });
		},
		onFinish: async () => onFinish([...originalMessages, assistantMessage]),
	});
	return createUIMessageStreamResponse({ stream });
}

function mcpServerUrl(config: AppConfig): string {
	const baseUrl = config.PUBLIC_BASE_URL || `http://127.0.0.1:${config.PORT}`;
	return new URL("/mcp", baseUrl).toString();
}

async function authorizedUser(
	sql: Sql,
	request: Request,
): Promise<string | null> {
	return resolveSessionUser(sql, request);
}

export function createChatRoutes(sql: Sql, config: AppConfig): Hono {
	const routes = new Hono();

	routes.get("/api/chats", async (c) => {
		const userId = await authorizedUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		const [chat] = await sql<
			{ id: string; pending_confirmation_id: string | null }[]
		>`
			SELECT id, pending_confirmation_id FROM chats
			WHERE user_id = ${userId}
			ORDER BY created_at DESC
			LIMIT 1
		`;
		if (!chat) {
			return c.json({
				id: null,
				messages: [],
				pending_confirmation: false,
			});
		}
		return c.json({
			id: chat.id,
			messages: await loadMessages(sql, chat.id),
			pending_confirmation: Boolean(chat.pending_confirmation_id),
		});
	});

	routes.post("/api/chats", async (c) => {
		const userId = await authorizedUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}
		const [chat] = await sql<{ id: string }[]>`
			INSERT INTO chats (user_id)
			VALUES (${userId})
			RETURNING id
		`;
		if (!chat) {
			throw new Error("Failed to create chat");
		}
		return c.json(
			{ id: chat.id, messages: [], pending_confirmation: false },
			201,
		);
	});

	routes.post("/api/chat", async (c) => {
		const userId = await authorizedUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		let body: unknown;
		try {
			body = await c.req.json();
		} catch (error) {
			if (error instanceof SyntaxError) {
				return c.json(
					{ code: "VALIDATION_ERROR", message: "Invalid chat request" },
					422,
				);
			}
			throw error;
		}
		const parsed = chatRequestSchema.safeParse(body);
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid chat request" },
				422,
			);
		}
		const { chat_id: chatId, message } = parsed.data;
		const [chat] = await sql<
			{
				id: string;
				pending_confirmation_id: string | null;
				clarification_asked: boolean;
			}[]
		>`
			SELECT id, pending_confirmation_id, clarification_asked
			FROM chats
			WHERE id = ${chatId} AND user_id = ${userId}
			LIMIT 1
		`;
		if (!chat) {
			return c.json({ code: "NOT_FOUND", message: "Chat not found" }, 404);
		}

		const originalMessages = await loadMessages(sql, chatId);
		const vagueRequest =
			originalMessages.length === 0 &&
			(isVagueFoodRequest(message) || isContextlessEditRequest(message));
		const highValueApproval =
			!chat.pending_confirmation_id &&
			latestHighValueTotal(originalMessages) !== null &&
			isExplicitApproval(message);
		const userMessage: ChatMessage = {
			id: generateId(),
			role: "user",
			parts: [{ type: "text", text: message }],
		};
		const messages = [...originalMessages, userMessage];
		const approvalRequested =
			Boolean(chat.pending_confirmation_id) && isExplicitApproval(message);
		if (chat.pending_confirmation_id && !approvalRequested) {
			await sql`
				UPDATE chats
				SET pending_confirmation_id = NULL
				WHERE id = ${chatId} AND user_id = ${userId}
			`;
		}

		if (chat.clarification_asked && !vagueRequest) {
			await sql`
				UPDATE chats
				SET clarification_asked = false
				WHERE id = ${chatId} AND user_id = ${userId}
			`;
		}
		if (!chat.clarification_asked && vagueRequest) {
			await sql`
				UPDATE chats
				SET clarification_asked = true
				WHERE id = ${chatId} AND user_id = ${userId}
			`;
			return textResponse(clarification, messages, (updatedMessages) =>
				saveMessages(sql, chatId, updatedMessages),
			);
		}

		const genieToken = await issueGenieToken(sql, userId);
		let client: Awaited<ReturnType<typeof createMCPClient>> | undefined;
		try {
			const mcpClient = await createMCPClient({
				transport: {
					type: "http",
					url: mcpServerUrl(config),
					headers: { Authorization: `Bearer ${genieToken}` },
					redirect: "error",
				},
				clientName: "twiggy-genie-web",
				version: "1.0.0",
			});
			client = mcpClient;
			const mcpTools = await mcpClient.tools();
			const { place_order: excludedOrderTool, ...readWriteTools } = mcpTools;
			void excludedOrderTool;
			const previewTool = tool({
				description:
					"Validate the cart and return a preview. Confirmation IDs are private server state; show the preview and wait for approval.",
				inputSchema: previewInputSchema,
				outputSchema: safePreviewOutputSchema,
				execute: async () => {
					const result = await mcpClient.callTool({
						name: "preview_order",
						arguments: {
							confirm_high_value: highValueApproval,
						},
					});
					const output = toolPayload(result);
					if (output.status === "ready") {
						const confirmationId = z
							.string()
							.uuid()
							.parse(output.confirmation_id);
						await sql`
							UPDATE chats
							SET pending_confirmation_id = ${confirmationId}
							WHERE id = ${chatId} AND user_id = ${userId}
						`;
					}
					return sanitizePreviewOutput(output);
				},
			});
			const orderValidationTool = tool({
				description: "Server-gated order placement.",
				inputSchema: confirmOrderSchema,
				outputSchema: orderOutputSchema,
			});
			const validationTools = {
				...mcpTools,
				preview_order: previewTool,
				place_order: orderValidationTool,
			};
			const validatedMessages = await validateUIMessages({
				messages,
				tools: validationTools,
			});
			const [profile] = await sql<
				{
					city: string;
					diet: string;
					allergens: string[];
					budget_inr: number;
					is_eval: boolean;
				}[]
			>`
				SELECT p.city, p.diet, p.allergens, p.budget_inr, u.is_eval
				FROM profiles p
				JOIN users u ON u.id = p.user_id
				WHERE p.user_id = ${userId}
				LIMIT 1
			`;
			if (!profile) {
				throw new Error("User profile is missing");
			}

			const tools = {
				...readWriteTools,
				preview_order: previewTool,
			};

			const approvalTools =
				approvalRequested && chat.pending_confirmation_id
					? {
							place_order: tool({
								description:
									"Place the previously previewed order after the user's explicit yes. The server supplies the confirmation.",
								inputSchema: confirmOrderSchema,
								outputSchema: orderOutputSchema,
								execute: async () => {
									return sql.begin(async (transaction) => {
										const [current] = await transaction<
											{ pending_confirmation_id: string | null }[]
										>`
										SELECT pending_confirmation_id
										FROM chats
										WHERE id = ${chatId} AND user_id = ${userId}
										FOR UPDATE
									`;
										if (
											current?.pending_confirmation_id !==
											chat.pending_confirmation_id
										) {
											return {
												code: "CONFIRMATION_INVALID",
												message: "The preview is no longer current.",
											};
										}
										const result = await mcpClient.callTool({
											name: "place_order",
											arguments: {
												confirmation_id: chat.pending_confirmation_id,
											},
										});
										await transaction`
										UPDATE chats
										SET pending_confirmation_id = NULL
										WHERE id = ${chatId} AND user_id = ${userId}
									`;
										return toolPayload(result);
									});
								},
							}),
						}
					: undefined;
			const chatTools = approvalTools ?? tools;
			const model = modelWithFallback(config);
			const result = streamText({
				model,
				system: [
					"You are Twiggy Genie, a concise food-ordering assistant.",
					"Use the provided MCP tools for restaurant search, menus, cart changes, previews, and order status. Never invent dishes, prices, availability, restaurant descriptions, or order results.",
					"If a search returns no matching restaurants or dishes, do not repeat an equivalent search. Tell the user no safe option matched and ask which constraint they would like to relax.",
					"When the user asks to get or order food and a safe match exists, choose a suitable option, add it to the cart, and preview it instead of only listing search results. For browsing or recommendation requests, do not add items unless asked.",
					"Use structured diet and allergen filters for profile restrictions. Use the exact-text query only for a named dish or restaurant; do not use broad terms like cuisine, lunch, or light as exact-text queries. If a search is empty, retry once without optional text or rating filters while preserving all profile restrictions and explicit price, time, and spice constraints.",
					"Never claim an order was placed unless the place_order tool output confirms it.",
					"Only place an order when the user explicitly says yes to the current preview or presses Confirm. An edit such as “yes but make it two” is not approval; update the cart and make a fresh preview.",
					"Present the full cart preview and ask for approval. Never expose or request a confirmation ID.",
					"The server controls confirm_high_value after an explicit yes to the preceding high-value warning; that approval only creates a preview and never places the order.",
					"For edits, use add_to_cart mode:set to change quantities, quantity:0 with mode:set to remove an item, and replace_cart:true when swapping to another restaurant.",
					"After completing tool calls, always give the user a concise text update. When the user says “yes but make it two,” treat it only as a quantity edit, update the current cart, preview it again, and explain the result.",
					"Respect the user's saved profile. The server enforces diet, allergens, budget, restaurant hours, and availability.",
					"Ask no more than one clarifying question for a vague order request; if the user answers, proceed using their answer and profile.",
					`Profile: city ${profile.city}; diet ${profile.diet}; allergens ${profile.allergens.join(", ") || "none"}; budget ₹${profile.budget_inr}.`,
				].join("\n"),
				messages: await convertToModelMessages(validatedMessages),
				tools: chatTools,
				...(approvalTools
					? { toolChoice: "required" as const }
					: { stopWhen: isStepCount(10) }),
				maxRetries: 2,
				streamRetries: 1,
				onFinish: async ({ usage, steps }) => {
					if (!profile.is_eval) return;
					const snapshot = {
						configured_provider: config.LLM_PROVIDER,
						configured_model: config.LLM_MODEL,
						input_tokens: usage.inputTokens ?? 0,
						output_tokens: usage.outputTokens ?? 0,
						total_tokens: usage.totalTokens ?? 0,
						steps: steps.map((step) => ({
							model: step.response.modelId,
							input_tokens: step.usage.inputTokens ?? 0,
							output_tokens: step.usage.outputTokens ?? 0,
							total_tokens: step.usage.totalTokens ?? 0,
						})),
					};
					await sql`
						INSERT INTO eval_usage (chat_id, usage)
						VALUES (${chatId}, ${sql.json(snapshot)})
						ON CONFLICT (chat_id)
						DO UPDATE SET usage = EXCLUDED.usage, recorded_at = now()
					`;
				},
			});

			return createUIMessageStreamResponse({
				stream: toUIMessageStream({
					stream: result.stream,
					onError: () => {
						console.error("Genie chat failed after provider fallback.");
						return "Genie is having trouble right now. Please try again in a moment.";
					},
					originalMessages: messages,
					onEnd: async ({ messages: updatedMessages }) => {
						try {
							await saveMessages(sql, chatId, updatedMessages);
						} finally {
							try {
								await client?.close();
							} finally {
								await revokeGenieToken(sql, genieToken);
							}
						}
					},
				}),
			});
		} catch (error) {
			try {
				await client?.close();
			} finally {
				await revokeGenieToken(sql, genieToken);
			}
			throw error;
		}
	});

	routes.post("/api/chats/:id/confirm", async (c) => {
		const userId = await authorizedUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}
		const chatId = z.string().uuid().safeParse(c.req.param("id"));
		if (!chatId.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid chat ID" },
				422,
			);
		}
		const [chat] = await sql<{ pending_confirmation_id: string | null }[]>`
			SELECT pending_confirmation_id
			FROM chats
			WHERE id = ${chatId.data} AND user_id = ${userId}
			LIMIT 1
		`;
		if (!chat) {
			return c.json({ code: "NOT_FOUND", message: "Chat not found" }, 404);
		}
		if (!chat.pending_confirmation_id) {
			return c.json(
				{
					code: "CONFIRMATION_INVALID",
					message: "There is no current preview to confirm",
				},
				409,
			);
		}

		const genieToken = await issueGenieToken(sql, userId);
		let client: Awaited<ReturnType<typeof createMCPClient>> | undefined;
		try {
			const mcpClient = await createMCPClient({
				transport: {
					type: "http",
					url: mcpServerUrl(config),
					headers: { Authorization: `Bearer ${genieToken}` },
					redirect: "error",
				},
				clientName: "twiggy-genie-confirm-button",
				version: "1.0.0",
			});
			client = mcpClient;
			const placement = await sql.begin(async (transaction) => {
				const [current] = await transaction<
					{ pending_confirmation_id: string | null }[]
				>`
					SELECT pending_confirmation_id
					FROM chats
					WHERE id = ${chatId.data} AND user_id = ${userId}
					FOR UPDATE
				`;
				if (current?.pending_confirmation_id !== chat.pending_confirmation_id) {
					return {
						status: "error" as const,
						payload: {
							code: "CONFIRMATION_INVALID",
							message: "The preview is no longer current.",
						},
					};
				}
				const result = await mcpClient.callTool({
					name: "place_order",
					arguments: {
						confirmation_id: chat.pending_confirmation_id,
					},
				});
				await transaction`
					UPDATE chats
					SET pending_confirmation_id = NULL
					WHERE id = ${chatId.data} AND user_id = ${userId}
				`;
				return {
					status: result.isError ? ("error" as const) : ("success" as const),
					payload: toolPayload(result),
				};
			});
			return placement.status === "error"
				? c.json(placement.payload, 409)
				: c.json(placement.payload);
		} finally {
			try {
				await client?.close();
			} finally {
				await revokeGenieToken(sql, genieToken);
			}
		}
	});

	return routes;
}
