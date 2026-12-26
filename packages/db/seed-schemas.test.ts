import { describe, expect, it } from "vitest";
import { dishSeedSchema } from "./seed-schemas.js";

describe("dish seed schema", () => {
	it.each([0, 5])("accepts spice level %i", (spiceLevel) => {
		expect(dishSeedSchema.shape.spice_level.safeParse(spiceLevel).success).toBe(
			true,
		);
	});

	it.each([-1, 6, 2.5])("rejects spice level %s", (spiceLevel) => {
		expect(dishSeedSchema.shape.spice_level.safeParse(spiceLevel).success).toBe(
			false,
		);
	});
});
