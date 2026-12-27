import { sql } from "drizzle-orm";
import {
	bigserial,
	boolean,
	check,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	primaryKey,
	smallint,
	text,
	time,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

export const dietEnum = pgEnum("diet", ["veg", "jain", "eggetarian", "nonveg"]);
export const orderStatusEnum = pgEnum("order_status", [
	"PLACED",
	"ACCEPTED",
	"PREPARING",
	"OUT_FOR_DELIVERY",
	"DELIVERED",
	"CANCELLED",
]);

export const users = pgTable("users", {
	id: uuid("id").primaryKey().defaultRandom(),
	email: text("email").unique(),
	passwordHash: text("password_hash"),
	isEval: boolean("is_eval").notNull().default(false),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

export const profiles = pgTable(
	"profiles",
	{
		userId: uuid("user_id")
			.primaryKey()
			.references(() => users.id, { onDelete: "cascade" }),
		name: text("name"),
		address: text("address"),
		city: text("city").notNull(),
		lat: doublePrecision("lat"),
		lng: doublePrecision("lng"),
		diet: dietEnum("diet").notNull(),
		allergens: text("allergens").array().notNull().default([]),
		budgetInr: integer("budget_inr").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [check("profiles_budget_positive", sql`${table.budgetInr} > 0`)],
);

export const authTokens = pgTable(
	"auth_tokens",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		kind: text("kind").notNull(),
		tokenHash: text("token_hash").notNull().unique(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"auth_tokens_kind_valid",
			sql`${table.kind} IN ('session', 'mcp', 'genie')`,
		),
	],
);

export const restaurants = pgTable(
	"restaurants",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		city: text("city").notNull(),
		area: text("area"),
		lat: doublePrecision("lat").notNull(),
		lng: doublePrecision("lng").notNull(),
		cuisines: text("cuisines").array().notNull(),
		rating: doublePrecision("rating"),
		description: text("description"),
		opensAt: time("opens_at"),
		closesAt: time("closes_at"),
		isActive: boolean("is_active").notNull().default(true),
	},
	(table) => [index("restaurants_city_idx").on(table.city)],
);

export const dishes = pgTable(
	"dishes",
	{
		id: text("id").primaryKey(),
		restaurantId: text("restaurant_id")
			.notNull()
			.references(() => restaurants.id),
		name: text("name").notNull(),
		cuisine: text("cuisine"),
		priceInr: integer("price_inr").notNull(),
		isVeg: boolean("is_veg").notNull(),
		isJain: boolean("is_jain").notNull().default(false),
		hasEgg: boolean("has_egg"),
		spiceLevel: smallint("spice_level"),
		allergens: text("allergens").array(),
		prepMin: integer("prep_min").notNull(),
		rating: doublePrecision("rating"),
		isAvailable: boolean("is_available").notNull().default(true),
	},
	(table) => [
		check("dishes_price_nonnegative", sql`${table.priceInr} >= 0`),
		check(
			"dishes_spice_level_range",
			sql`${table.spiceLevel} IS NULL OR ${table.spiceLevel} BETWEEN 0 AND 5`,
		),
		index("dishes_restaurant_price_idx").on(table.restaurantId, table.priceInr),
	],
);

export const carts = pgTable("carts", {
	id: uuid("id").primaryKey().defaultRandom(),
	userId: uuid("user_id")
		.notNull()
		.unique()
		.references(() => users.id, { onDelete: "cascade" }),
	restaurantId: text("restaurant_id").references(() => restaurants.id),
	version: integer("version").notNull().default(1),
	budgetCapInr: integer("budget_cap_inr"),
	extraAllergens: text("extra_allergens").array().notNull().default([]),
	stricterDiet: dietEnum("stricter_diet"),
	updatedAt: timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

export const cartItems = pgTable(
	"cart_items",
	{
		cartId: uuid("cart_id")
			.notNull()
			.references(() => carts.id, { onDelete: "cascade" }),
		dishId: text("dish_id")
			.notNull()
			.references(() => dishes.id),
		quantity: integer("quantity").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.cartId, table.dishId] }),
		check("cart_items_quantity_range", sql`${table.quantity} BETWEEN 1 AND 50`),
	],
);

export const confirmations = pgTable("confirmations", {
	id: uuid("id").primaryKey().defaultRandom(),
	userId: uuid("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	cartId: uuid("cart_id")
		.notNull()
		.references(() => carts.id, { onDelete: "cascade" }),
	cartVersion: integer("cart_version").notNull(),
	totalInr: integer("total_inr").notNull(),
	snapshot: jsonb("snapshot").notNull(),
	expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
	consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

export const orders = pgTable(
	"orders",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		restaurantId: text("restaurant_id")
			.notNull()
			.references(() => restaurants.id),
		confirmationId: uuid("confirmation_id")
			.notNull()
			.unique()
			.references(() => confirmations.id),
		status: orderStatusEnum("status").notNull().default("PLACED"),
		totalInr: integer("total_inr").notNull(),
		etaAt: timestamp("eta_at", { withTimezone: true }).notNull(),
		schedule: jsonb("schedule").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		index("orders_user_created_idx").on(table.userId, table.createdAt),
	],
);

export const orderItems = pgTable(
	"order_items",
	{
		orderId: uuid("order_id")
			.notNull()
			.references(() => orders.id, { onDelete: "cascade" }),
		dishId: text("dish_id")
			.notNull()
			.references(() => dishes.id),
		name: text("name").notNull(),
		unitPriceInr: integer("unit_price_inr").notNull(),
		quantity: integer("quantity").notNull(),
	},
	(table) => [primaryKey({ columns: [table.orderId, table.dishId] })],
);

export const orderEvents = pgTable(
	"order_events",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		orderId: uuid("order_id")
			.notNull()
			.references(() => orders.id, { onDelete: "cascade" }),
		status: orderStatusEnum("status").notNull(),
		at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
	},
	(table) => [
		uniqueIndex("order_events_order_status_unique").on(
			table.orderId,
			table.status,
		),
	],
);

export const chats = pgTable("chats", {
	id: uuid("id").primaryKey().defaultRandom(),
	userId: uuid("user_id")
		.notNull()
		.references(() => users.id, { onDelete: "cascade" }),
	pendingConfirmationId: uuid("pending_confirmation_id").references(
		() => confirmations.id,
		{ onDelete: "set null" },
	),
	clarificationAsked: boolean("clarification_asked").notNull().default(false),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

export const messages = pgTable(
	"messages",
	{
		id: bigserial("id", { mode: "number" }).primaryKey(),
		chatId: uuid("chat_id")
			.notNull()
			.references(() => chats.id, { onDelete: "cascade" }),
		role: text("role").notNull(),
		content: jsonb("content").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"messages_role_valid",
			sql`${table.role} IN ('user', 'assistant', 'tool')`,
		),
		index("messages_chat_id_idx").on(table.chatId, table.id),
	],
);

export const evalUsage = pgTable("eval_usage", {
	chatId: uuid("chat_id")
		.primaryKey()
		.references(() => chats.id, { onDelete: "cascade" }),
	usage: jsonb("usage").notNull(),
	recordedAt: timestamp("recorded_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});
