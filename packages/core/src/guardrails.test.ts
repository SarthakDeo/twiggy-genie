import { describe, expect, it } from "vitest";
import { AppError } from "./errors.js";
import {
	assertDishAllowed,
	assertRestaurantOpen,
	assertWithinBudget,
	type DishSafetyData,
	isRestaurantOpen,
	requiresHighValueConfirmation,
	resolveStricterDiet,
} from "./guardrails.js";

const vegetarianDish: DishSafetyData = {
	id: "D-veg",
	isVeg: true,
	isJain: true,
	hasEgg: false,
	allergens: [],
};

function expectGuardrailError(
	action: () => void,
	code: AppError["code"],
): void {
	let caught: unknown;
	try {
		action();
	} catch (error) {
		caught = error;
	}
	expect(caught).toBeInstanceOf(AppError);
	expect(caught).toMatchObject({ code });
}

describe("allergen guardrail", () => {
	it("blocks a listed allergen and allows a safe dish", () => {
		const dish = { ...vegetarianDish, allergens: ["peanut"] };
		expectGuardrailError(
			() => assertDishAllowed(dish, "veg", ["peanut"]),
			"ALLERGEN_BLOCKED",
		);
		expect(() =>
			assertDishAllowed(vegetarianDish, "veg", ["peanut"]),
		).not.toThrow();
	});

	it("blocks unknown allergen data when the diner has an allergy", () => {
		expectGuardrailError(
			() =>
				assertDishAllowed({ ...vegetarianDish, allergens: null }, "veg", [
					"peanut",
				]),
			"ALLERGEN_BLOCKED",
		);
	});
});

describe("diet guardrail", () => {
	it("blocks egg dishes for vegetarians and permits verified vegetarian dishes", () => {
		expectGuardrailError(
			() => assertDishAllowed({ ...vegetarianDish, hasEgg: true }, "veg", []),
			"DIET_BLOCKED",
		);
		expect(() => assertDishAllowed(vegetarianDish, "veg", [])).not.toThrow();
	});

	it("blocks unknown diet data and non-Jain dishes for Jain diners", () => {
		expectGuardrailError(
			() => assertDishAllowed({ ...vegetarianDish, hasEgg: null }, "veg", []),
			"DIET_BLOCKED",
		);
		expectGuardrailError(
			() => assertDishAllowed({ ...vegetarianDish, isJain: false }, "jain", []),
			"DIET_BLOCKED",
		);
	});

	it("accepts stricter requested diets and rejects loosening a profile", () => {
		expect(resolveStricterDiet("veg", "jain")).toBe("jain");
		expectGuardrailError(
			() => resolveStricterDiet("veg", "nonveg"),
			"DIET_BLOCKED",
		);
	});
});

describe("budget and high-value guardrails", () => {
	it("accepts totals within the cap and blocks totals over it", () => {
		expect(() => assertWithinBudget(300, 300)).not.toThrow();
		expectGuardrailError(() => assertWithinBudget(301, 300), "BUDGET_EXCEEDED");
	});

	it("requires an additional confirmation only above ₹2,000", () => {
		expect(requiresHighValueConfirmation(2_000)).toBe(false);
		expect(requiresHighValueConfirmation(2_001)).toBe(true);
	});
});

describe("restaurant opening guardrail", () => {
	it("blocks inactive or outside-hours restaurants and permits open restaurants", () => {
		const now = new Date("2026-12-26T14:00:00+05:30");
		const hours = { isActive: true, opensAt: "10:00", closesAt: "23:00" };
		expect(() => assertRestaurantOpen(hours, now)).not.toThrow();
		expectGuardrailError(
			() => assertRestaurantOpen({ ...hours, isActive: false }, now),
			"RESTAURANT_CLOSED",
		);
		expect(isRestaurantOpen(hours, new Date("2026-12-26T23:30:00+05:30"))).toBe(
			false,
		);
	});

	it("handles opening hours that cross midnight", () => {
		const lateHours = {
			isActive: true,
			opensAt: "18:00",
			closesAt: "02:00",
		};
		expect(
			isRestaurantOpen(lateHours, new Date("2026-12-26T01:00:00+05:30")),
		).toBe(true);
		expect(
			isRestaurantOpen(lateHours, new Date("2026-12-26T03:00:00+05:30")),
		).toBe(false);
	});
});
