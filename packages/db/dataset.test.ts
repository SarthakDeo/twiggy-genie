import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { dishSeedSchema, restaurantSeedSchema } from "./seed-schemas.js";

describe("source dataset", () => {
	it("contains the expected restaurant and dish counts and spice range", async () => {
		const restaurants = restaurantSeedSchema
			.array()
			.parse(
				JSON.parse(
					await readFile(
						new URL("../../data/restaurants.json", import.meta.url),
						"utf8",
					),
				) as unknown,
			);
		const dishes = dishSeedSchema
			.array()
			.parse(
				JSON.parse(
					await readFile(
						new URL("../../data/dishes.json", import.meta.url),
						"utf8",
					),
				) as unknown,
			);

		expect(restaurants).toHaveLength(120);
		expect(dishes).toHaveLength(3000);
		expect(Math.min(...dishes.map((dish) => dish.spice_level))).toBe(0);
		expect(Math.max(...dishes.map((dish) => dish.spice_level))).toBe(5);
	});
});
