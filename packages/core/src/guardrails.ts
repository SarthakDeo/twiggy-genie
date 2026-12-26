import { AppError } from "./errors.js";

export const HIGH_VALUE_INR = 2_000;

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export type DishSafetyData = {
	id: string;
	isVeg: boolean | null;
	isJain: boolean | null;
	hasEgg: boolean | null;
	allergens: string[] | null;
};

export type RestaurantOpeningData = {
	isActive: boolean;
	opensAt: string | null;
	closesAt: string | null;
};

function assertDietAllowed(diet: Diet, dish: DishSafetyData): void {
	if (diet === "nonveg") {
		return;
	}

	if (dish.isVeg !== true) {
		throw new AppError("DIET_BLOCKED", "Dish is not verified as vegetarian", {
			dish_id: dish.id,
		});
	}

	if (dish.hasEgg === null) {
		throw new AppError("DIET_BLOCKED", "Dish egg data is unknown", {
			dish_id: dish.id,
		});
	}

	if (diet === "veg" && dish.hasEgg) {
		throw new AppError(
			"DIET_BLOCKED",
			"Egg dishes are not allowed for this diet",
			{
				dish_id: dish.id,
			},
		);
	}

	if (diet === "jain" && (dish.hasEgg || dish.isJain !== true)) {
		throw new AppError(
			"DIET_BLOCKED",
			"Dish is not verified as Jain-friendly",
			{
				dish_id: dish.id,
			},
		);
	}
}

export function resolveStricterDiet(
	profileDiet: Diet,
	requestedDiet?: Diet,
): Diet {
	if (!requestedDiet || requestedDiet === profileDiet) {
		return profileDiet;
	}

	const allowedTightenings: Record<Diet, readonly Diet[]> = {
		jain: ["jain"],
		veg: ["veg", "jain"],
		eggetarian: ["eggetarian", "veg", "jain"],
		nonveg: ["nonveg", "eggetarian", "veg", "jain"],
	};

	if (!allowedTightenings[profileDiet].includes(requestedDiet)) {
		throw new AppError(
			"DIET_BLOCKED",
			"A request cannot loosen the profile diet",
		);
	}
	return requestedDiet;
}

export function assertDishAllowed(
	dish: DishSafetyData,
	diet: Diet,
	profileAllergens: readonly string[],
	extraAllergens: readonly string[] = [],
): void {
	assertDietAllowed(diet, dish);

	const restricted = new Set(
		[...profileAllergens, ...extraAllergens].map((allergen) =>
			allergen.trim().toLowerCase(),
		),
	);
	if (restricted.size === 0) {
		return;
	}
	if (dish.allergens === null) {
		throw new AppError("ALLERGEN_BLOCKED", "Dish allergen data is unknown", {
			dish_id: dish.id,
		});
	}

	const found = dish.allergens
		.map((allergen) => allergen.trim().toLowerCase())
		.find((allergen) => restricted.has(allergen));
	if (found) {
		throw new AppError(
			"ALLERGEN_BLOCKED",
			"Dish contains a restricted allergen",
			{
				dish_id: dish.id,
				allergen: found,
			},
		);
	}
}

export function assertWithinBudget(
	totalInr: number,
	budgetCapInr: number,
): void {
	if (
		!Number.isSafeInteger(totalInr) ||
		!Number.isSafeInteger(budgetCapInr) ||
		totalInr < 0 ||
		budgetCapInr < 1
	) {
		throw new AppError(
			"VALIDATION_ERROR",
			"Budget values must be valid rupee amounts",
		);
	}
	if (totalInr > budgetCapInr) {
		throw new AppError("BUDGET_EXCEEDED", "Cart total exceeds the budget cap", {
			total_inr: totalInr,
			budget_cap_inr: budgetCapInr,
		});
	}
}

export function requiresHighValueConfirmation(totalInr: number): boolean {
	return totalInr > HIGH_VALUE_INR;
}

function parseClock(value: string): number {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
	if (!match) {
		throw new AppError(
			"VALIDATION_ERROR",
			"Restaurant opening time is invalid",
		);
	}
	return Number(match[1]) * 60 + Number(match[2]);
}

function localMinuteOfDay(now: Date, timeZone: string): number {
	const parts = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const hour = Number(parts.find((part) => part.type === "hour")?.value);
	const minute = Number(parts.find((part) => part.type === "minute")?.value);
	if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
		throw new AppError(
			"VALIDATION_ERROR",
			"Could not read local restaurant time",
		);
	}
	return hour * 60 + minute;
}

export function isRestaurantOpen(
	restaurant: RestaurantOpeningData,
	now: Date,
	timeZone = "Asia/Kolkata",
): boolean {
	if (!restaurant.isActive || !restaurant.opensAt || !restaurant.closesAt) {
		return false;
	}

	const opens = parseClock(restaurant.opensAt);
	const closes = parseClock(restaurant.closesAt);
	const current = localMinuteOfDay(now, timeZone);
	if (opens === closes) {
		return false;
	}
	return opens < closes
		? current >= opens && current < closes
		: current >= opens || current < closes;
}

export function assertRestaurantOpen(
	restaurant: RestaurantOpeningData,
	now: Date,
	timeZone?: string,
): void {
	if (!isRestaurantOpen(restaurant, now, timeZone)) {
		throw new AppError("RESTAURANT_CLOSED", "Restaurant is closed");
	}
}
