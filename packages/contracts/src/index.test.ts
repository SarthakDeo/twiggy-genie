import { describe, expect, it } from "vitest";
import { evalProfileSchema, profileSchema, signupSchema } from "./index.js";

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
});
