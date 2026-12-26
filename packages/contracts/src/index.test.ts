import { describe, expect, it } from "vitest";
import {
	addToCartSchema,
	evalProfileSchema,
	profileSchema,
	searchRestaurantsSchema,
	signupSchema,
} from "./index.js";

describe("profile contracts", () => {
	it("normalizes allergens and allows an omitted eval budget", () => {
		const profile = evalProfileSchema.parse({
			diet: "veg",
			allergens: [" Peanut ", "peanut"],
			city: " Bengaluru ",
		});

		expect(profile.allergens).toEqual(["peanut"]);
		expect(profile.budget).toBeUndefined();
	});

	it("rejects identity fields supplied by clients", () => {
		const profile = {
			city: "Bengaluru",
			diet: "veg",
			allergens: [],
			budget_inr: 500,
			user_id: "another-user",
		};

		expect(profileSchema.safeParse(profile).success).toBe(false);
	});

	it("requires an Argon2-eligible password length on signup", () => {
		const signup = {
			email: "person@example.com",
			password: "short",
			city: "Bengaluru",
			diet: "veg",
			allergens: [],
			budget_inr: 500,
		};

		expect(signupSchema.safeParse(signup).success).toBe(false);
	});

	it("accepts spice filters from 0 to 5 and rejects out-of-range values", () => {
		expect(searchRestaurantsSchema.safeParse({ spice_min: 0 }).success).toBe(
			true,
		);
		expect(searchRestaurantsSchema.safeParse({ spice_max: 5 }).success).toBe(
			true,
		);
		expect(searchRestaurantsSchema.safeParse({ spice_max: 6 }).success).toBe(
			false,
		);
	});

	it("only permits zero quantity when setting a cart item", () => {
		expect(
			addToCartSchema.safeParse({
				dish_id: "D0001",
				quantity: 0,
				mode: "set",
			}).success,
		).toBe(true);
		expect(
			addToCartSchema.safeParse({
				dish_id: "D0001",
				quantity: 0,
			}).success,
		).toBe(false);
	});
});
