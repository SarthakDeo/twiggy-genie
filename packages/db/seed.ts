import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { dishSeedSchema, restaurantSeedSchema } from "./seed-schemas.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
	throw new Error("DATABASE_URL is required");
}

const sql = postgres(databaseUrl);
const restaurantRows = restaurantSeedSchema
	.array()
	.parse(
		JSON.parse(
			await readFile(
				new URL("../../data/restaurants.json", import.meta.url),
				"utf8",
			),
		) as unknown,
	);
const dishRows = dishSeedSchema
	.array()
	.parse(
		JSON.parse(
			await readFile(
				new URL("../../data/dishes.json", import.meta.url),
				"utf8",
			),
		) as unknown,
	);

try {
	await sql.begin(async (tx) => {
		const restaurantValues = restaurantRows.map((restaurant) => {
			const [opensAt, closesAt] = restaurant.open_hours.split("-");
			return {
				id: restaurant.id,
				name: restaurant.name,
				city: restaurant.city,
				lat: restaurant.lat,
				lng: restaurant.lng,
				cuisines: [restaurant.cuisine],
				rating: restaurant.rating,
				description: restaurant.description,
				opens_at: opensAt ?? null,
				closes_at: closesAt ?? null,
				is_active: restaurant.is_open,
			};
		});
		await tx`
			INSERT INTO restaurants ${tx(restaurantValues, [
				"id",
				"name",
				"city",
				"lat",
				"lng",
				"cuisines",
				"rating",
				"description",
				"opens_at",
				"closes_at",
				"is_active",
			])}
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				city = EXCLUDED.city,
				lat = EXCLUDED.lat,
				lng = EXCLUDED.lng,
				cuisines = EXCLUDED.cuisines,
				rating = EXCLUDED.rating,
				description = EXCLUDED.description,
				opens_at = EXCLUDED.opens_at,
				closes_at = EXCLUDED.closes_at,
				is_active = EXCLUDED.is_active
		`;

		const dishValues = dishRows.map((dish) => ({
			id: dish.id,
			restaurant_id: dish.restaurant_id,
			name: dish.name,
			cuisine: null,
			price_inr: dish.price,
			is_veg: dish.veg_type !== "nonveg",
			is_jain: dish.jain_friendly,
			has_egg: dish.veg_type === "egg",
			spice_level: dish.spice_level,
			allergens: dish.allergens,
			prep_min: dish.prep_minutes,
			rating: dish.rating,
			is_available: true,
		}));
		await tx`
			INSERT INTO dishes ${tx(dishValues, [
				"id",
				"restaurant_id",
				"name",
				"cuisine",
				"price_inr",
				"is_veg",
				"is_jain",
				"has_egg",
				"spice_level",
				"allergens",
				"prep_min",
				"rating",
				"is_available",
			])}
			ON CONFLICT (id) DO UPDATE SET
				restaurant_id = EXCLUDED.restaurant_id,
				name = EXCLUDED.name,
				price_inr = EXCLUDED.price_inr,
				is_veg = EXCLUDED.is_veg,
				is_jain = EXCLUDED.is_jain,
				has_egg = EXCLUDED.has_egg,
				spice_level = EXCLUDED.spice_level,
				allergens = EXCLUDED.allergens,
				prep_min = EXCLUDED.prep_min,
				rating = EXCLUDED.rating,
				is_available = EXCLUDED.is_available
		`;
	});
} finally {
	await sql.end();
}
