import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	doublePrecision,
	integer,
	pgEnum,
	pgTable,
	smallint,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";

export const dietEnum = pgEnum("diet", ["veg", "jain", "eggetarian", "nonveg"]);

export const users = pgTable("users", {
	id: uuid("id").primaryKey().defaultRandom(),
	email: text("email").unique(),
	passwordHash: text("password_hash"),
	isEval: boolean("is_eval").notNull().default(false),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

export const profiles = pgTable("profiles", {
	userId: uuid("user_id").primaryKey(),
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
});

export const restaurants = pgTable("restaurants", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	city: text("city").notNull(),
	area: text("area"),
	lat: doublePrecision("lat").notNull(),
	lng: doublePrecision("lng").notNull(),
	cuisines: text("cuisines").array().notNull(),
	rating: doublePrecision("rating"),
	description: text("description"),
	opensAt: text("opens_at"),
	closesAt: text("closes_at"),
	isActive: boolean("is_active").notNull().default(true),
});

export const dishes = pgTable(
	"dishes",
	{
		id: text("id").primaryKey(),
		restaurantId: text("restaurant_id").notNull(),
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
		check(
			"dishes_spice_level_range",
			sql`${table.spiceLevel} IS NULL OR ${table.spiceLevel} BETWEEN 0 AND 5`,
		),
	],
);
