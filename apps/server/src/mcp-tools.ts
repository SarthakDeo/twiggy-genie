import { McpServer } from "@modelcontextprotocol/server";
import {
	addToCartSchema,
	cancelOrderSchema,
	getMenuSchema,
	placeOrderSchema,
	previewOrderSchema,
	searchRestaurantsSchema,
	trackOrderSchema,
} from "@twiggy/contracts";
import { AppError } from "@twiggy/core";
import type postgres from "postgres";
import * as z from "zod/v4";
import { CommerceService } from "./commerce-service.js";
import type { AppConfig } from "./config.js";

type Sql = ReturnType<typeof postgres>;

const dishSearchSchema = z.object({
	dish_id: z.string(),
	name: z.string(),
	price_inr: z.number().int(),
	spice_level: z.number().int().min(0).max(5).nullable(),
	eta_min: z.number().int(),
});

const searchOutputSchema = z.object({
	results: z.array(
		z.object({
			restaurant_id: z.string(),
			name: z.string(),
			rating: z.number().nullable(),
			is_open: z.boolean(),
			eta_min: z.number().int(),
			matching_dishes: z.array(dishSearchSchema),
		}),
	),
	hidden_by_guardrails: z.number().int(),
});

const menuOutputSchema = z.object({
	restaurant_id: z.string(),
	name: z.string(),
	is_open: z.boolean(),
	dishes: z.array(
		z.object({
			dish_id: z.string(),
			name: z.string(),
			price_inr: z.number().int(),
			is_veg: z.boolean(),
			is_jain: z.boolean(),
			spice_level: z.number().int().min(0).max(5).nullable(),
			allergens: z.array(z.string()),
			prep_min: z.number().int(),
			rating: z.number().nullable(),
		}),
	),
	hidden_by_guardrails: z.number().int(),
});

const cartViewSchema = z.object({
	cart_id: z.string().uuid(),
	version: z.number().int(),
	restaurant: z
		.object({
			id: z.string(),
			name: z.string(),
			is_open: z.boolean(),
		})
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

const previewOutputSchema = z.discriminatedUnion("status", [
	z.object({
		status: z.literal("ready"),
		confirmation_id: z.string().uuid(),
		expires_at: z.string(),
		cart: cartViewSchema,
	}),
	z.object({
		status: z.literal("needs_high_value_confirmation"),
		total_inr: z.number().int(),
	}),
]);

const placeOutputSchema = z.object({
	order_id: z.string().uuid(),
	status: z.literal("PLACED"),
	total_inr: z.number().int(),
	eta_at: z.string(),
});

const trackOutputSchema = z.object({
	order_id: z.string().uuid(),
	status: z.enum([
		"PLACED",
		"ACCEPTED",
		"PREPARING",
		"OUT_FOR_DELIVERY",
		"DELIVERED",
		"CANCELLED",
	]),
	eta_at: z.string(),
	timeline: z.array(
		z.object({
			status: z.enum([
				"PLACED",
				"ACCEPTED",
				"PREPARING",
				"OUT_FOR_DELIVERY",
				"DELIVERED",
				"CANCELLED",
			]),
			at: z.string(),
		}),
	),
});

const cancelOutputSchema = z.object({
	order_id: z.string().uuid(),
	status: z.literal("CANCELLED"),
});

function toolError(error: AppError) {
	const payload = {
		code: error.code,
		message: error.message,
		...(error.details ? { details: error.details } : {}),
	};
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: JSON.stringify(payload) }],
	};
}

async function runTool<T>(operation: () => Promise<T>) {
	try {
		const result = await operation();
		return {
			content: [{ type: "text" as const, text: JSON.stringify(result) }],
			structuredContent: result,
		};
	} catch (error) {
		if (error instanceof AppError) {
			return toolError(error);
		}
		throw error;
	}
}

export function createCommerceMcpServer(
	sql: Sql,
	config: AppConfig,
	userId: string,
): McpServer {
	const server = new McpServer({ name: "twiggy-genie", version: "1.0.0" });
	const commerce = new CommerceService(sql, config);

	server.registerTool(
		"search_restaurants",
		{
			description:
				"Search restaurants and dishes in your profile city. Diet and allergen filters can only tighten your profile restrictions.",
			inputSchema: searchRestaurantsSchema,
			outputSchema: searchOutputSchema,
			annotations: { readOnlyHint: true },
		},
		(input) => runTool(() => commerce.searchRestaurants(userId, input)),
	);

	server.registerTool(
		"get_menu",
		{
			description:
				"Get a restaurant menu with unavailable or guardrail-blocked dishes omitted. Restaurant opening is rechecked when adding items.",
			inputSchema: getMenuSchema,
			outputSchema: menuOutputSchema,
			annotations: { readOnlyHint: true },
		},
		(input) => runTool(() => commerce.getMenu(userId, input)),
	);

	server.registerTool(
		"add_to_cart",
		{
			description:
				"Add or edit a dish in your cart. The server rechecks allergens, diet, budget, dish availability, and restaurant opening hours.",
			inputSchema: addToCartSchema,
			outputSchema: cartViewSchema,
			annotations: { readOnlyHint: false },
		},
		(input) => runTool(() => commerce.addToCart(userId, input)),
	);

	server.registerTool(
		"view_cart",
		{
			description: "View your current cart and its totals.",
			inputSchema: z.object({}),
			outputSchema: cartViewSchema,
			annotations: { readOnlyHint: true },
		},
		() => runTool(() => commerce.viewCart(userId)),
	);

	server.registerTool(
		"preview_order",
		{
			description:
				"Validate and preview the current cart. Show the complete preview to the user and wait for explicit approval before calling place_order.",
			inputSchema: previewOrderSchema,
			outputSchema: previewOutputSchema,
			annotations: { readOnlyHint: false },
		},
		(input) =>
			runTool(() => commerce.previewOrder(userId, input.confirm_high_value)),
	);

	server.registerTool(
		"place_order",
		{
			description:
				"Place the order only with an unexpired, unused confirmation_id returned by preview_order after the user explicitly approves the preview.",
			inputSchema: placeOrderSchema,
			outputSchema: placeOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		(input) =>
			runTool(() => commerce.placeOrder(userId, input.confirmation_id)),
	);

	server.registerTool(
		"track_order",
		{
			description: "Advance and view the status timeline for your order.",
			inputSchema: trackOrderSchema,
			outputSchema: trackOutputSchema,
			annotations: { readOnlyHint: false },
		},
		(input) => runTool(() => commerce.trackOrder(userId, input.order_id)),
	);

	server.registerTool(
		"cancel_order",
		{
			description:
				"Cancel your order while its current status is PLACED or ACCEPTED.",
			inputSchema: cancelOrderSchema,
			outputSchema: cancelOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: true },
		},
		(input) => runTool(() => commerce.cancelOrder(userId, input.order_id)),
	);

	return server;
}
