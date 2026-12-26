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

await sql.begin(async (tx) => {
	await tx`TRUNCATE dishes, restaurants RESTART IDENTITY CASCADE`;

	for (const restaurant of restaurantRows) {
		const [opensAt, closesAt] = restaurant.open_hours.split("-");
		await tx`
      INSERT INTO restaurants
        (id, name, city, lat, lng, cuisines, rating, description, opens_at, closes_at, is_active)
      VALUES
        (${restaurant.id}, ${restaurant.name}, ${restaurant.city}, ${restaurant.lat},
         ${restaurant.lng}, ${[restaurant.cuisine]}, ${restaurant.rating},
         ${restaurant.description}, ${opensAt ?? null}, ${closesAt ?? null},
         ${restaurant.is_open})
    `;
	}

	for (const dish of dishRows) {
		await tx`
      INSERT INTO dishes
        (id, restaurant_id, name, cuisine, price_inr, is_veg, is_jain, has_egg,
         spice_level, allergens, prep_min, rating, is_available)
      VALUES
        (${dish.id}, ${dish.restaurant_id}, ${dish.name}, NULL, ${dish.price},
         ${dish.veg_type !== "nonveg"}, ${dish.jain_friendly},
         ${dish.veg_type === "egg" ? true : dish.veg_type === "nonveg" ? false : null},
         ${dish.spice_level}, ${dish.allergens}, ${dish.prep_minutes},
         ${dish.rating}, true)
    `;
	}
});

await sql.end();
