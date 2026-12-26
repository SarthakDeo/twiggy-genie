import {
	addToCartSchema,
	getMenuSchema,
	placeOrderSchema,
	previewOrderSchema,
	searchRestaurantsSchema,
} from "@twiggy/contracts";
import { AppError, type AppErrorCode } from "@twiggy/core";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type postgres from "postgres";
import { resolveSessionUser } from "./auth-routes.js";
import { CommerceService } from "./commerce-service.js";
import type { AppConfig } from "./config.js";

type Sql = ReturnType<typeof postgres>;
type ApiEnvironment = { Variables: { userId: string } };
type ApiContext = Context<ApiEnvironment>;

const errorStatus: Record<AppErrorCode, ContentfulStatusCode> = {
	UNAUTHORIZED: 401,
	NOT_FOUND: 404,
	VALIDATION_ERROR: 422,
	ALLERGEN_BLOCKED: 422,
	DIET_BLOCKED: 422,
	BUDGET_EXCEEDED: 422,
	RESTAURANT_CLOSED: 409,
	DISH_UNAVAILABLE: 409,
	CART_EMPTY: 409,
	RESTAURANT_CONFLICT: 409,
	CONFIRMATION_INVALID: 409,
	CONFIRMATION_EXPIRED: 409,
	CONFIRMATION_USED: 409,
	CART_CHANGED: 409,
	CANNOT_CANCEL: 409,
	RATE_LIMITED: 429,
};

async function respond<T>(
	context: ApiContext,
	operation: () => Promise<T>,
	status: ContentfulStatusCode = 200,
): Promise<Response> {
	try {
		return context.json(await operation(), status);
	} catch (error) {
		if (error instanceof AppError) {
			return context.json(
				{
					code: error.code,
					message: error.message,
					...(error.details ? { details: error.details } : {}),
				},
				errorStatus[error.code],
			);
		}
		throw error;
	}
}

function optionalNumber(value: string | undefined): number | undefined {
	return value === undefined ? undefined : Number(value);
}

function optionalBoolean(
	value: string | undefined,
): boolean | string | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (value === "true") {
		return true;
	}
	if (value === "false") {
		return false;
	}
	return value;
}

async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch (error) {
		if (error instanceof SyntaxError) {
			return null;
		}
		throw error;
	}
}

export function createCommerceRoutes(
	sql: Sql,
	config: AppConfig,
): Hono<ApiEnvironment> {
	const routes = new Hono<ApiEnvironment>();
	const commerce = new CommerceService(sql, config);

	routes.use("/api/*", async (c, next) => {
		const userId = await resolveSessionUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}
		c.set("userId", userId);
		await next();
	});

	routes.get("/api/restaurants", (c) => {
		const params = c.req.query();
		const parsed = searchRestaurantsSchema.safeParse({
			query: params.q,
			cuisine: params.cuisine,
			veg_only: optionalBoolean(params.veg_only),
			max_price_inr: optionalNumber(params.max_price_inr),
			min_rating: optionalNumber(params.min_rating),
			max_eta_min: optionalNumber(params.max_eta_min),
			spice_min: optionalNumber(params.spice_min),
			spice_max: optionalNumber(params.spice_max),
			open_now: optionalBoolean(params.open_now),
			limit: optionalNumber(params.limit),
			diet: params.diet,
			exclude_allergens: params.exclude_allergens?.split(","),
		});
		if (!parsed.success) {
			return c.json(
				{
					code: "VALIDATION_ERROR",
					message: "Invalid restaurant search filters",
				},
				422,
			);
		}
		return respond(c, () =>
			commerce.searchRestaurants(c.get("userId"), parsed.data),
		);
	});

	routes.get("/api/restaurants/:id/menu", (c) => {
		const params = c.req.query();
		const parsed = getMenuSchema.safeParse({
			restaurant_id: c.req.param("id"),
			max_price_inr: optionalNumber(params.max_price_inr),
			spice_max: optionalNumber(params.spice_max),
			diet: params.diet,
			exclude_allergens: params.exclude_allergens?.split(","),
		});
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid menu filters" },
				422,
			);
		}
		return respond(c, () => commerce.getMenu(c.get("userId"), parsed.data));
	});

	routes.get("/api/cart", (c) =>
		respond(c, () => commerce.viewCart(c.get("userId"))),
	);

	routes.delete("/api/cart", async (c) => {
		await commerce.clearCart(c.get("userId"));
		return c.body(null, 204);
	});

	routes.post("/api/cart/items", async (c) => {
		const parsed = addToCartSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid cart change" },
				422,
			);
		}
		return respond(c, () => commerce.addToCart(c.get("userId"), parsed.data));
	});

	routes.post("/api/orders/preview", async (c) => {
		const parsed = previewOrderSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid preview request" },
				422,
			);
		}
		return respond(c, () =>
			commerce.previewOrder(c.get("userId"), parsed.data.confirm_high_value),
		);
	});

	routes.get("/api/orders", (c) =>
		respond(c, async () => {
			return sql`
				SELECT id AS order_id, status, total_inr, eta_at, created_at
				FROM orders
				WHERE user_id = ${c.get("userId")}
				ORDER BY created_at DESC
			`;
		}),
	);

	routes.post("/api/orders", async (c) => {
		const parsed = placeOrderSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid order request" },
				422,
			);
		}
		return respond(
			c,
			() => commerce.placeOrder(c.get("userId"), parsed.data.confirmation_id),
			201,
		);
	});

	routes.get("/api/orders/:id", (c) =>
		respond(c, () => commerce.trackOrder(c.get("userId"), c.req.param("id"))),
	);

	routes.post("/api/orders/:id/cancel", (c) =>
		respond(c, () => commerce.cancelOrder(c.get("userId"), c.req.param("id"))),
	);

	return routes;
}
