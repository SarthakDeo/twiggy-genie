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
		for (const restaurant of restaurantRows) {
			const [opensAt, closesAt] = restaurant.open_hours.split("-");
			await tx`
        INSERT INTO restaurants
          (id, name, city, lat, lng, cuisines, rating, description, opens_at, closes_at, is_active)
        VALUES
          (${restaurant.id}, ${restaurant.name}, ${restaurant.city}, ${restaurant.lat},
           ${restaurant.lng}, ${[restaurant.cuisine]}, ${restaurant.rating},
           ${restaurant.description}, ${opensAt ?? null}::time, ${closesAt ?? null}::time,
           ${restaurant.is_open})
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
		}
	});
} finally {
	await sql.end();
}
