import type {
	AddToCartInput,
	GetMenuInput,
	SearchRestaurantsInput,
} from "@twiggy/contracts";
import {
	AppError,
	assertDishAllowed,
	assertRestaurantOpen,
	assertWithinBudget,
	type Diet,
	type DishSafetyData,
	isRestaurantOpen,
	type RestaurantOpeningData,
	requiresHighValueConfirmation,
	resolveStricterDiet,
} from "@twiggy/core";
import type postgres from "postgres";
import type { AppConfig } from "./config.js";

type Sql = ReturnType<typeof postgres>;

type ProfileRow = {
	name: string | null;
	address: string | null;
	city: string;
	lat: number | null;
	lng: number | null;
	diet: Diet;
	allergens: string[];
	budget_inr: number;
};

type RestaurantRow = RestaurantOpeningData & {
	id: string;
	name: string;
	city: string;
	lat: number;
	lng: number;
	cuisines: string[];
	rating: number | null;
};

type DishRow = DishSafetyData & {
	name: string;
	restaurantId: string;
	priceInr: number;
	prepMin: number;
	rating: number | null;
	isAvailable: boolean;
	spiceLevel: number | null;
};

type RestaurantDishRow = {
	restaurant_id: string;
	restaurant_name: string;
	restaurant_city: string;
	restaurant_lat: number;
	restaurant_lng: number;
	restaurant_cuisines: string[];
	restaurant_rating: number | null;
	restaurant_is_active: boolean;
	restaurant_opens_at: string | null;
	restaurant_closes_at: string | null;
	dish_id: string | null;
	dish_name: string | null;
	price_inr: number | null;
	is_veg: boolean | null;
	is_jain: boolean | null;
	has_egg: boolean | null;
	spice_level: number | null;
	allergens: string[] | null;
	prep_min: number | null;
	dish_rating: number | null;
	is_available: boolean | null;
};

type CartRow = {
	id: string;
	restaurant_id: string | null;
	version: number;
	budget_cap_inr: number | null;
	extra_allergens: string[];
	stricter_diet: Diet | null;
};

type CartLineRow = {
	dish_id: string;
	name: string;
	restaurant_id: string;
	restaurant_name: string;
	restaurant_city: string;
	restaurant_lat: number;
	restaurant_lng: number;
	restaurant_is_active: boolean;
	restaurant_opens_at: string | null;
	restaurant_closes_at: string | null;
	quantity: number;
	price_inr: number;
	is_veg: boolean | null;
	is_jain: boolean | null;
	has_egg: boolean | null;
	spice_level: number | null;
	allergens: string[] | null;
	prep_min: number;
	is_available: boolean;
};

type CartViewLine = {
	dish_id: string;
	name: string;
	quantity: number;
	unit_price_inr: number;
	line_total_inr: number;
	spice_level: number | null;
	allergens: string[];
};

const ORDER_STATUSES = [
	"PLACED",
	"ACCEPTED",
	"PREPARING",
	"OUT_FOR_DELIVERY",
	"DELIVERED",
] as const;
type OrderStatus = (typeof ORDER_STATUSES)[number] | "CANCELLED";

function cleanName(value: string): string {
	return value
		.replace(/[\p{Cc}<>]/gu, "")
		.trim()
		.slice(0, 120);
}

function isDishAllowed(
	dish: DishSafetyData,
	diet: Diet,
	profileAllergens: readonly string[],
	extraAllergens: readonly string[],
): boolean {
	try {
		assertDishAllowed(dish, diet, profileAllergens, extraAllergens);
		return true;
	} catch (error) {
		if (
			error instanceof AppError &&
			(error.code === "ALLERGEN_BLOCKED" || error.code === "DIET_BLOCKED")
		) {
			return false;
		}
		throw error;
	}
}

function toRestaurant(row: RestaurantDishRow): RestaurantRow {
	return {
		id: row.restaurant_id,
		name: row.restaurant_name,
		city: row.restaurant_city,
		lat: row.restaurant_lat,
		lng: row.restaurant_lng,
		cuisines: row.restaurant_cuisines,
		rating: row.restaurant_rating,
		isActive: row.restaurant_is_active,
		opensAt: row.restaurant_opens_at,
		closesAt: row.restaurant_closes_at,
	};
}

function toDish(row: RestaurantDishRow): DishRow | null {
	if (
		row.dish_id === null ||
		row.dish_name === null ||
		row.price_inr === null ||
		row.prep_min === null ||
		row.is_available === null
	) {
		return null;
	}

	return {
		id: row.dish_id,
		name: row.dish_name,
		restaurantId: row.restaurant_id,
		priceInr: row.price_inr,
		isVeg: row.is_veg,
		isJain: row.is_jain,
		hasEgg: row.has_egg,
		allergens: row.allergens,
		prepMin: row.prep_min,
		rating: row.dish_rating,
		isAvailable: row.is_available,
		spiceLevel: row.spice_level,
	};
}

function haversineKm(
	from: { lat: number; lng: number },
	to: { lat: number; lng: number },
): number {
	const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
	const latDistance = toRadians(to.lat - from.lat);
	const lngDistance = toRadians(to.lng - from.lng);
	const value =
		Math.sin(latDistance / 2) ** 2 +
		Math.cos(toRadians(from.lat)) *
			Math.cos(toRadians(to.lat)) *
			Math.sin(lngDistance / 2) ** 2;
	return 6_371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function etaMinutes(
	dish: Pick<DishRow, "prepMin">,
	restaurant: Pick<RestaurantRow, "lat" | "lng">,
	profile: ProfileRow,
	cityCenter: { lat: number; lng: number },
): number {
	const destination =
		profile.lat !== null && profile.lng !== null
			? { lat: profile.lat, lng: profile.lng }
			: cityCenter;
	const travel = Math.ceil((haversineKm(restaurant, destination) / 20) * 60);
	return dish.prepMin + travel;
}

function uniqueRestaurants(
	rows: readonly RestaurantDishRow[],
): RestaurantRow[] {
	const unique = new Map<string, RestaurantRow>();
	for (const row of rows) {
		if (!unique.has(row.restaurant_id)) {
			unique.set(row.restaurant_id, toRestaurant(row));
		}
	}
	return [...unique.values()];
}

function cityCenter(restaurants: readonly RestaurantRow[]): {
	lat: number;
	lng: number;
} {
	if (restaurants.length === 0) {
		return { lat: 0, lng: 0 };
	}
	return {
		lat:
			restaurants.reduce((sum, restaurant) => sum + restaurant.lat, 0) /
			restaurants.length,
		lng:
			restaurants.reduce((sum, restaurant) => sum + restaurant.lng, 0) /
			restaurants.length,
	};
}

async function advanceOrder(
	transaction: postgres.TransactionSql,
	userId: string,
	orderId: string,
	order: { status: string; schedule: unknown },
	now: Date,
): Promise<string> {
	let status = ORDER_STATUSES.find((candidate) => candidate === order.status);
	if (!status) {
		return order.status;
	}
	if (typeof order.schedule !== "object" || order.schedule === null) {
		throw new Error("Order schedule is invalid");
	}

	for (
		let index = ORDER_STATUSES.indexOf(status) + 1;
		index < ORDER_STATUSES.length;
		index += 1
	) {
		const nextStatus = ORDER_STATUSES[index];
		if (!nextStatus) {
			continue;
		}
		const dueValue = Reflect.get(order.schedule, nextStatus);
		if (typeof dueValue !== "string") {
			throw new Error("Order schedule is incomplete");
		}
		const dueAt = new Date(dueValue);
		if (Number.isNaN(dueAt.getTime())) {
			throw new Error("Order schedule contains an invalid timestamp");
		}
		if (dueAt.getTime() > now.getTime()) {
			break;
		}

		await transaction`
			UPDATE orders SET status = ${nextStatus}
			WHERE id = ${orderId} AND user_id = ${userId}
		`;
		await transaction`
			INSERT INTO order_events (order_id, status, at)
			VALUES (${orderId}, ${nextStatus}, ${dueAt})
			ON CONFLICT (order_id, status) DO NOTHING
		`;
		status = nextStatus;
	}

	return status;
}

export class CommerceService {
	constructor(
		private readonly sql: Sql,
		private readonly config: AppConfig,
		private readonly clock: () => Date = () => new Date(),
	) {}

	private async profile(
		userId: string,
		client: Sql = this.sql,
	): Promise<ProfileRow> {
		const [profile] = await client<ProfileRow[]>`
			SELECT name, address, city, lat, lng, diet, allergens, budget_inr
			FROM profiles
			WHERE user_id = ${userId}
			LIMIT 1
		`;
		if (!profile) {
			throw new AppError("NOT_FOUND", "Profile not found");
		}
		return profile;
	}

	private async cityRestaurants(
		city: string,
		client: Sql = this.sql,
	): Promise<RestaurantDishRow[]> {
		return client<RestaurantDishRow[]>`
			SELECT
				r.id AS restaurant_id,
				r.name AS restaurant_name,
				r.city AS restaurant_city,
				r.lat AS restaurant_lat,
				r.lng AS restaurant_lng,
				r.cuisines AS restaurant_cuisines,
				r.rating AS restaurant_rating,
				r.is_active AS restaurant_is_active,
				to_char(r.opens_at, 'HH24:MI') AS restaurant_opens_at,
				to_char(r.closes_at, 'HH24:MI') AS restaurant_closes_at,
				d.id AS dish_id,
				d.name AS dish_name,
				d.price_inr,
				d.is_veg,
				d.is_jain,
				d.has_egg,
				d.spice_level,
				d.allergens,
				d.prep_min,
				d.rating AS dish_rating,
				d.is_available
			FROM restaurants r
			LEFT JOIN dishes d ON d.restaurant_id = r.id
			WHERE r.city = ${city}
			ORDER BY r.id, d.id
		`;
	}

	async searchRestaurants(userId: string, input: SearchRestaurantsInput) {
		const profile = await this.profile(userId);
		const diet = resolveStricterDiet(profile.diet, input.diet);
		const extraAllergens = input.exclude_allergens ?? [];
		const rows = await this.cityRestaurants(profile.city);
		const restaurants = uniqueRestaurants(rows);
		const center = cityCenter(restaurants);
		const grouped = new Map<string, RestaurantDishRow[]>();
		for (const row of rows) {
			const group = grouped.get(row.restaurant_id) ?? [];
			group.push(row);
			grouped.set(row.restaurant_id, group);
		}

		let hiddenByGuardrails = 0;
		const results = [];
		for (const restaurant of restaurants) {
			const sourceRows = grouped.get(restaurant.id) ?? [];
			const isOpen = isRestaurantOpen(restaurant, this.clock());
			if (input.open_now && !isOpen) {
				hiddenByGuardrails += sourceRows.filter(
					(row) => row.dish_id !== null,
				).length;
				continue;
			}
			if (
				input.cuisine &&
				!restaurant.cuisines.some(
					(cuisine) => cuisine.toLowerCase() === input.cuisine?.toLowerCase(),
				)
			) {
				continue;
			}
			if (
				input.min_rating !== undefined &&
				(restaurant.rating === null || restaurant.rating < input.min_rating)
			) {
				continue;
			}

			const matchingDishes = [];
			for (const row of sourceRows) {
				const dish = toDish(row);
				if (!dish || !dish.isAvailable) {
					continue;
				}
				if (
					input.query &&
					!restaurant.name.toLowerCase().includes(input.query.toLowerCase()) &&
					!dish.name.toLowerCase().includes(input.query.toLowerCase())
				) {
					continue;
				}

				if (!isDishAllowed(dish, diet, profile.allergens, extraAllergens)) {
					hiddenByGuardrails += 1;
					continue;
				}
				if (input.veg_only && (dish.isVeg !== true || dish.hasEgg !== false)) {
					continue;
				}
				if (
					input.max_price_inr !== undefined &&
					dish.priceInr > input.max_price_inr
				) {
					continue;
				}
				if (
					input.spice_min !== undefined &&
					(dish.spiceLevel === null || dish.spiceLevel < input.spice_min)
				) {
					continue;
				}
				if (
					input.spice_max !== undefined &&
					(dish.spiceLevel === null || dish.spiceLevel > input.spice_max)
				) {
					continue;
				}

				const eta = etaMinutes(dish, restaurant, profile, center);
				if (input.max_eta_min !== undefined && eta > input.max_eta_min) {
					continue;
				}
				matchingDishes.push({
					dish_id: dish.id,
					name: cleanName(dish.name),
					price_inr: dish.priceInr,
					spice_level: dish.spiceLevel,
					eta_min: eta,
				});
			}

			if (matchingDishes.length > 0) {
				results.push({
					restaurant_id: restaurant.id,
					name: cleanName(restaurant.name),
					rating: restaurant.rating,
					is_open: isOpen,
					eta_min: Math.max(...matchingDishes.map((dish) => dish.eta_min)),
					matching_dishes: matchingDishes,
				});
			}
		}

		return {
			results: results
				.sort((left, right) => (right.rating ?? 0) - (left.rating ?? 0))
				.slice(0, input.limit),
			hidden_by_guardrails: hiddenByGuardrails,
		};
	}

	async getMenu(userId: string, input: GetMenuInput) {
		const profile = await this.profile(userId);
		const diet = resolveStricterDiet(profile.diet, input.diet);
		const rows = await this.cityRestaurants(profile.city);
		const restaurant = rows
			.filter((row) => row.restaurant_id === input.restaurant_id)
			.map(toRestaurant)[0];
		if (!restaurant) {
			throw new AppError("NOT_FOUND", "Restaurant not found");
		}

		let hiddenByGuardrails = 0;
		const dishes = [];
		for (const row of rows) {
			if (row.restaurant_id !== restaurant.id) {
				continue;
			}
			const dish = toDish(row);
			if (!dish || !dish.isAvailable) {
				continue;
			}
			if (
				!isDishAllowed(
					dish,
					diet,
					profile.allergens,
					input.exclude_allergens ?? [],
				)
			) {
				hiddenByGuardrails += 1;
				continue;
			}
			if (
				input.max_price_inr !== undefined &&
				dish.priceInr > input.max_price_inr
			) {
				continue;
			}
			if (
				input.spice_max !== undefined &&
				(dish.spiceLevel === null || dish.spiceLevel > input.spice_max)
			) {
				continue;
			}

			dishes.push({
				dish_id: dish.id,
				name: cleanName(dish.name),
				price_inr: dish.priceInr,
				is_veg: dish.isVeg === true,
				is_jain: dish.isJain === true,
				spice_level: dish.spiceLevel,
				allergens: dish.allergens ?? ["unknown"],
				prep_min: dish.prepMin,
				rating: dish.rating,
			});
		}
		return {
			restaurant_id: restaurant.id,
			name: cleanName(restaurant.name),
			is_open: isRestaurantOpen(restaurant, this.clock()),
			dishes,
			hidden_by_guardrails: hiddenByGuardrails,
		};
	}

	private async ensureCart(
		userId: string,
		client: Sql = this.sql,
	): Promise<CartRow> {
		const [cart] = await client<CartRow[]>`
			INSERT INTO carts (user_id)
			VALUES (${userId})
			ON CONFLICT (user_id) DO UPDATE SET updated_at = carts.updated_at
			RETURNING id, restaurant_id, version, budget_cap_inr, extra_allergens, stricter_diet
		`;
		if (!cart) {
			throw new Error("Failed to load cart");
		}
		return cart;
	}

	private async cartLines(
		cartId: string,
		client: Sql = this.sql,
	): Promise<CartLineRow[]> {
		return client<CartLineRow[]>`
			SELECT
				d.id AS dish_id,
				d.name,
				d.restaurant_id,
				r.name AS restaurant_name,
				r.city AS restaurant_city,
				r.lat AS restaurant_lat,
				r.lng AS restaurant_lng,
				r.is_active AS restaurant_is_active,
				to_char(r.opens_at, 'HH24:MI') AS restaurant_opens_at,
				to_char(r.closes_at, 'HH24:MI') AS restaurant_closes_at,
				ci.quantity,
				d.price_inr,
				d.is_veg,
				d.is_jain,
				d.has_egg,
				d.spice_level,
				d.allergens,
				d.prep_min,
				d.is_available
			FROM cart_items ci
			JOIN dishes d ON d.id = ci.dish_id
			JOIN restaurants r ON r.id = d.restaurant_id
			WHERE ci.cart_id = ${cartId}
			ORDER BY d.id
		`;
	}

	private async cartView(userId: string) {
		const profile = await this.profile(userId);
		const cart = await this.ensureCart(userId);
		const rows = await this.cartLines(cart.id);
		const first = rows[0];
		const total = rows.reduce(
			(sum, row) => sum + row.price_inr * row.quantity,
			0,
		);
		const restaurants = await this.cityRestaurants(profile.city);
		const restaurantRows = uniqueRestaurants(restaurants);
		const center = cityCenter(restaurantRows);
		const lines: CartViewLine[] = rows.map((row) => ({
			dish_id: row.dish_id,
			name: cleanName(row.name),
			quantity: row.quantity,
			unit_price_inr: row.price_inr,
			line_total_inr: row.price_inr * row.quantity,
			spice_level: row.spice_level,
			allergens: row.allergens ?? ["unknown"],
		}));
		const eta =
			rows.length === 0
				? null
				: Math.max(
						...rows.map((row) =>
							etaMinutes(
								{
									prepMin: row.prep_min,
								},
								{ lat: row.restaurant_lat, lng: row.restaurant_lng },
								profile,
								center,
							),
						),
					);

		return {
			cart_id: cart.id,
			version: cart.version,
			restaurant: first
				? {
						id: first.restaurant_id,
						name: cleanName(first.restaurant_name),
						is_open: isRestaurantOpen(
							{
								isActive: first.restaurant_is_active,
								opensAt: first.restaurant_opens_at,
								closesAt: first.restaurant_closes_at,
							},
							this.clock(),
						),
					}
				: null,
			items: lines,
			total_inr: total,
			budget_cap_inr: cart.budget_cap_inr ?? profile.budget_inr,
			eta_min: eta,
		};
	}

	async viewCart(userId: string) {
		return this.cartView(userId);
	}

	async addToCart(userId: string, input: AddToCartInput) {
		const profile = await this.profile(userId);
		const now = this.clock();

		await this.sql.begin(async (transaction) => {
			await this.ensureCart(userId, transaction);
			const [cart] = await transaction<CartRow[]>`
				SELECT id, restaurant_id, version, budget_cap_inr, extra_allergens, stricter_diet
				FROM carts
				WHERE user_id = ${userId}
				FOR UPDATE
			`;
			if (!cart) {
				throw new Error("Cart disappeared during update");
			}

			const [dish] = await transaction<
				{
					id: string;
					name: string;
					restaurant_id: string;
					price_inr: number;
					is_veg: boolean | null;
					is_jain: boolean | null;
					has_egg: boolean | null;
					allergens: string[] | null;
					is_available: boolean;
					is_active: boolean;
					opens_at: string | null;
					closes_at: string | null;
				}[]
			>`
				SELECT
					d.id, d.name, d.restaurant_id, d.price_inr, d.is_veg,
					d.is_jain, d.has_egg, d.allergens, d.is_available, r.is_active,
					to_char(r.opens_at, 'HH24:MI') AS opens_at,
					to_char(r.closes_at, 'HH24:MI') AS closes_at
				FROM dishes d
				JOIN restaurants r ON r.id = d.restaurant_id
				WHERE d.id = ${input.dish_id}
				LIMIT 1
			`;
			if (!dish) {
				throw new AppError("NOT_FOUND", "Dish not found");
			}
			if (!dish.is_available) {
				throw new AppError("DISH_UNAVAILABLE", "Dish is unavailable");
			}
			assertRestaurantOpen(
				{
					isActive: dish.is_active,
					opensAt: dish.opens_at,
					closesAt: dish.closes_at,
				},
				now,
			);

			const lines = await this.cartLines(cart.id, transaction);
			const switchingRestaurant =
				cart.restaurant_id !== null &&
				cart.restaurant_id !== dish.restaurant_id &&
				lines.length > 0;
			if (switchingRestaurant && !input.replace_cart) {
				throw new AppError(
					"RESTAURANT_CONFLICT",
					"Cart belongs to another restaurant",
				);
			}
			if (switchingRestaurant) {
				await transaction`DELETE FROM cart_items WHERE cart_id = ${cart.id}`;
			}

			const currentDiet = switchingRestaurant
				? profile.diet
				: (cart.stricter_diet ?? profile.diet);
			const effectiveDiet = resolveStricterDiet(currentDiet, input.diet);
			const extraAllergens = switchingRestaurant
				? [...new Set(input.exclude_allergens ?? [])]
				: [
						...new Set([
							...cart.extra_allergens,
							...(input.exclude_allergens ?? []),
						]),
					];
			const newBudget = switchingRestaurant
				? input.max_total_inr
				: (input.max_total_inr ?? cart.budget_cap_inr ?? undefined);

			assertDishAllowed(
				{
					id: dish.id,
					isVeg: dish.is_veg,
					isJain: dish.is_jain,
					hasEgg: dish.has_egg,
					allergens: dish.allergens,
				},
				effectiveDiet,
				profile.allergens,
				extraAllergens,
			);

			const previousQuantity = switchingRestaurant
				? 0
				: (lines.find((line) => line.dish_id === dish.id)?.quantity ?? 0);
			const nextQuantity =
				input.mode === "set"
					? input.quantity
					: previousQuantity + input.quantity;
			if (nextQuantity > 50) {
				throw new AppError(
					"VALIDATION_ERROR",
					"Quantity exceeds the per-dish limit",
				);
			}

			const projected = switchingRestaurant
				? []
				: lines.filter((line) => line.dish_id !== dish.id);
			if (nextQuantity > 0) {
				projected.push({
					dish_id: dish.id,
					name: dish.name,
					restaurant_id: dish.restaurant_id,
					restaurant_name: "",
					restaurant_city: "",
					restaurant_lat: 0,
					restaurant_lng: 0,
					restaurant_is_active: dish.is_active,
					restaurant_opens_at: dish.opens_at,
					restaurant_closes_at: dish.closes_at,
					quantity: nextQuantity,
					price_inr: dish.price_inr,
					is_veg: dish.is_veg,
					is_jain: dish.is_jain,
					has_egg: dish.has_egg,
					spice_level: null,
					allergens: dish.allergens,
					prep_min: 0,
					is_available: dish.is_available,
				});
			}

			for (const line of projected) {
				assertDishAllowed(
					{
						id: line.dish_id,
						isVeg: line.is_veg,
						isJain: line.is_jain,
						hasEgg: line.has_egg,
						allergens: line.allergens,
					},
					effectiveDiet,
					profile.allergens,
					extraAllergens,
				);
			}
			const total = projected.reduce(
				(sum, line) => sum + line.price_inr * line.quantity,
				0,
			);
			assertWithinBudget(total, newBudget ?? profile.budget_inr);

			if (nextQuantity === 0) {
				await transaction`
					DELETE FROM cart_items
					WHERE cart_id = ${cart.id} AND dish_id = ${dish.id}
				`;
			} else {
				await transaction`
					INSERT INTO cart_items (cart_id, dish_id, quantity)
					VALUES (${cart.id}, ${dish.id}, ${nextQuantity})
					ON CONFLICT (cart_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity
				`;
			}

			const isEmpty = projected.length === 0;
			await transaction`
				UPDATE carts
				SET
					restaurant_id = ${isEmpty ? null : dish.restaurant_id},
					version = version + 1,
					budget_cap_inr = ${isEmpty ? null : (newBudget ?? null)},
					extra_allergens = ${isEmpty ? [] : extraAllergens},
					stricter_diet = ${isEmpty ? null : effectiveDiet},
					updated_at = now()
				WHERE id = ${cart.id}
			`;
		});

		return this.cartView(userId);
	}

	async clearCart(userId: string): Promise<void> {
		await this.sql.begin(async (transaction) => {
			const cart = await this.ensureCart(userId, transaction);
			await transaction`DELETE FROM cart_items WHERE cart_id = ${cart.id}`;
			await transaction`
				UPDATE carts
				SET restaurant_id = NULL,
					version = version + 1,
					budget_cap_inr = NULL,
					extra_allergens = '{}',
					stricter_diet = NULL,
					updated_at = now()
				WHERE id = ${cart.id}
			`;
		});
	}

	private async validateCart(
		userId: string,
		client: Sql,
	): Promise<{
		cart: CartRow;
		profile: ProfileRow;
		lines: CartLineRow[];
		total: number;
		eta: number;
	}> {
		const profile = await this.profile(userId, client);
		const cart = await this.ensureCart(userId, client);
		const lines = await this.cartLines(cart.id, client);
		if (lines.length === 0) {
			throw new AppError("CART_EMPTY", "Cart is empty");
		}

		const restaurant = lines[0];
		if (!restaurant) {
			throw new AppError("CART_EMPTY", "Cart restaurant is missing");
		}
		assertRestaurantOpen(
			{
				isActive: restaurant.restaurant_is_active,
				opensAt: restaurant.restaurant_opens_at,
				closesAt: restaurant.restaurant_closes_at,
			},
			this.clock(),
		);

		const diet = cart.stricter_diet ?? profile.diet;
		for (const line of lines) {
			if (line.restaurant_id !== restaurant.restaurant_id) {
				throw new AppError(
					"RESTAURANT_CONFLICT",
					"Cart contains multiple restaurants",
				);
			}
			if (!line.is_available) {
				throw new AppError("DISH_UNAVAILABLE", "Dish is unavailable");
			}
			assertDishAllowed(
				{
					id: line.dish_id,
					isVeg: line.is_veg,
					isJain: line.is_jain,
					hasEgg: line.has_egg,
					allergens: line.allergens,
				},
				diet,
				profile.allergens,
				cart.extra_allergens,
			);
		}

		const total = lines.reduce(
			(sum, line) => sum + line.price_inr * line.quantity,
			0,
		);
		assertWithinBudget(total, cart.budget_cap_inr ?? profile.budget_inr);

		const restaurantRows = await this.cityRestaurants(profile.city, client);
		const center = cityCenter(uniqueRestaurants(restaurantRows));
		const eta = Math.max(
			...lines.map((line) =>
				etaMinutes(
					{ prepMin: line.prep_min },
					{ lat: line.restaurant_lat, lng: line.restaurant_lng },
					profile,
					center,
				),
			),
		);

		return { cart, profile, lines, total, eta };
	}

	async previewOrder(userId: string, confirmHighValue = false) {
		return this.sql.begin(async (transaction) => {
			await this.ensureCart(userId, transaction);
			await transaction`
				SELECT id
				FROM carts
				WHERE user_id = ${userId}
				FOR UPDATE
			`;
			const validated = await this.validateCart(userId, transaction);
			if (requiresHighValueConfirmation(validated.total) && !confirmHighValue) {
				return {
					status: "needs_high_value_confirmation" as const,
					total_inr: validated.total,
				};
			}

			const expiresAt = new Date(this.clock().getTime() + 10 * 60 * 1000);
			const snapshot = {
				total_inr: validated.total,
				confirm_high_value: confirmHighValue,
			};
			const [confirmation] = await transaction`
				INSERT INTO confirmations
					(user_id, cart_id, cart_version, total_inr, snapshot, expires_at)
				VALUES
					(${userId}, ${validated.cart.id}, ${validated.cart.version},
					 ${validated.total}, ${transaction.json(snapshot)}::jsonb, ${expiresAt})
				RETURNING id, expires_at
			`;
			if (!confirmation) {
				throw new Error("Failed to create confirmation");
			}
			const firstLine = validated.lines[0];
			if (!firstLine) {
				throw new AppError("CART_EMPTY", "Cart is empty");
			}

			return {
				status: "ready" as const,
				confirmation_id: confirmation.id,
				expires_at: confirmation.expires_at.toISOString(),
				cart: {
					cart_id: validated.cart.id,
					version: validated.cart.version,
					restaurant: {
						id: firstLine.restaurant_id,
						name: cleanName(firstLine.restaurant_name),
						is_open: true,
					},
					items: validated.lines.map((line) => ({
						dish_id: line.dish_id,
						name: cleanName(line.name),
						quantity: line.quantity,
						unit_price_inr: line.price_inr,
						line_total_inr: line.price_inr * line.quantity,
						spice_level: line.spice_level,
						allergens: line.allergens ?? ["unknown"],
					})),
					total_inr: validated.total,
					budget_cap_inr:
						validated.cart.budget_cap_inr ?? validated.profile.budget_inr,
					eta_min: validated.eta,
				},
			};
		});
	}

	async placeOrder(userId: string, confirmationId: string) {
		return this.sql.begin(async (transaction) => {
			const [confirmation] = await transaction<
				{
					id: string;
					cart_id: string;
					cart_version: number;
					total_inr: number;
					snapshot: unknown;
					expires_at: Date;
					consumed_at: Date | null;
				}[]
			>`
				SELECT id, cart_id, cart_version, total_inr, snapshot, expires_at, consumed_at
				FROM confirmations
				WHERE id = ${confirmationId} AND user_id = ${userId}
				FOR UPDATE
			`;
			if (!confirmation) {
				throw new AppError("CONFIRMATION_INVALID", "Confirmation is invalid");
			}
			if (confirmation.consumed_at) {
				throw new AppError(
					"CONFIRMATION_USED",
					"Confirmation was already used",
				);
			}
			if (confirmation.expires_at.getTime() <= this.clock().getTime()) {
				throw new AppError("CONFIRMATION_EXPIRED", "Confirmation has expired");
			}

			const [cart] = await transaction<CartRow[]>`
				SELECT id, restaurant_id, version, budget_cap_inr, extra_allergens, stricter_diet
				FROM carts
				WHERE id = ${confirmation.cart_id} AND user_id = ${userId}
				FOR UPDATE
			`;
			if (!cart || cart.version !== confirmation.cart_version) {
				throw new AppError("CART_CHANGED", "Cart changed after preview");
			}

			const validated = await this.validateCart(userId, transaction);
			if (validated.total !== confirmation.total_inr) {
				throw new AppError("CART_CHANGED", "Cart changed after preview");
			}
			const snapshot =
				typeof confirmation.snapshot === "object" &&
				confirmation.snapshot !== null
					? confirmation.snapshot
					: null;
			const highValueConfirmed =
				snapshot !== null &&
				"confirm_high_value" in snapshot &&
				snapshot.confirm_high_value === true;
			if (
				requiresHighValueConfirmation(validated.total) &&
				!highValueConfirmed
			) {
				throw new AppError(
					"CONFIRMATION_INVALID",
					"High-value confirmation is required",
				);
			}

			const now = this.clock();
			const speed = this.config.SIM_SPEED;
			const firstLine = validated.lines[0];
			if (!firstLine) {
				throw new AppError("CART_EMPTY", "Cart is empty");
			}
			const dueTimes = {
				ACCEPTED: new Date(now.getTime() + 30_000 * speed),
				PREPARING: new Date(now.getTime() + 60_000 * speed),
				OUT_FOR_DELIVERY: new Date(now.getTime() + 120_000 * speed),
				DELIVERED: new Date(
					now.getTime() + Math.max(180_000, validated.eta * 60_000) * speed,
				),
			};
			const [order] = await transaction`
				INSERT INTO orders
					(user_id, restaurant_id, confirmation_id, total_inr, eta_at, schedule)
				VALUES
					(${userId}, ${firstLine.restaurant_id}, ${confirmationId},
					 ${validated.total}, ${dueTimes.DELIVERED}, ${transaction.json(dueTimes)}::jsonb)
				RETURNING id, status, total_inr, eta_at
			`;
			if (!order) {
				throw new Error("Failed to place order");
			}

			for (const line of validated.lines) {
				await transaction`
					INSERT INTO order_items (order_id, dish_id, name, unit_price_inr, quantity)
					VALUES (${order.id}, ${line.dish_id}, ${cleanName(line.name)}, ${line.price_inr}, ${line.quantity})
				`;
			}
			await transaction`
				INSERT INTO order_events (order_id, status)
				VALUES (${order.id}, 'PLACED')
			`;
			await transaction`
				UPDATE confirmations
				SET consumed_at = ${now}
				WHERE id = ${confirmationId}
			`;
			await transaction`DELETE FROM cart_items WHERE cart_id = ${cart.id}`;
			await transaction`
				UPDATE carts
				SET restaurant_id = NULL,
					version = version + 1,
					budget_cap_inr = NULL,
					extra_allergens = '{}',
					stricter_diet = NULL,
					updated_at = ${now}
				WHERE id = ${cart.id}
			`;

			return {
				order_id: order.id,
				status: "PLACED" as const,
				total_inr: order.total_inr,
				eta_at: order.eta_at.toISOString(),
			};
		});
	}

	async trackOrder(userId: string, orderId?: string) {
		const selected = orderId
			? await this.sql<{ id: string }[]>`
					SELECT id FROM orders WHERE id = ${orderId} AND user_id = ${userId} LIMIT 1
				`
			: await this.sql<{ id: string }[]>`
					SELECT id FROM orders
					WHERE user_id = ${userId}
					ORDER BY created_at DESC
					LIMIT 1
				`;
		const orderIdToTrack = selected[0]?.id;
		if (!orderIdToTrack) {
			throw new AppError("NOT_FOUND", "Order not found");
		}

		await this.sql.begin(async (transaction) => {
			const [order] = await transaction<
				{
					status: string;
					schedule: unknown;
				}[]
			>`
				SELECT status, schedule
				FROM orders
				WHERE id = ${orderIdToTrack} AND user_id = ${userId}
				FOR UPDATE
			`;
			if (!order) {
				throw new AppError("NOT_FOUND", "Order not found");
			}

			await advanceOrder(
				transaction,
				userId,
				orderIdToTrack,
				order,
				this.clock(),
			);
		});

		const [order] = await this.sql<
			{
				status: OrderStatus;
				eta_at: Date;
			}[]
		>`
			SELECT status, eta_at
			FROM orders
			WHERE id = ${orderIdToTrack} AND user_id = ${userId}
		`;
		if (!order) {
			throw new AppError("NOT_FOUND", "Order not found");
		}

		const timeline = await this.sql<{ status: OrderStatus; at: Date }[]>`
			SELECT event.status, event.at
			FROM order_events event
			JOIN orders own_order ON own_order.id = event.order_id
			WHERE event.order_id = ${orderIdToTrack}
				AND own_order.user_id = ${userId}
			ORDER BY event.at, event.id
		`;
		return {
			order_id: orderIdToTrack,
			status: order.status,
			eta_at: order.eta_at.toISOString(),
			timeline: timeline.map((event) => ({
				status: event.status,
				at: event.at.toISOString(),
			})),
		};
	}

	async cancelOrder(userId: string, orderId: string) {
		return this.sql.begin(async (transaction) => {
			const [order] = await transaction<
				{ status: OrderStatus; schedule: unknown }[]
			>`
				SELECT status, schedule
				FROM orders
				WHERE id = ${orderId} AND user_id = ${userId}
				FOR UPDATE
			`;
			if (!order) {
				throw new AppError("NOT_FOUND", "Order not found");
			}
			const currentStatus = await advanceOrder(
				transaction,
				userId,
				orderId,
				order,
				this.clock(),
			);
			if (currentStatus !== "PLACED" && currentStatus !== "ACCEPTED") {
				throw new AppError("CANNOT_CANCEL", "Order can no longer be cancelled");
			}

			const now = this.clock();
			await transaction`
				UPDATE orders
				SET status = 'CANCELLED'
				WHERE id = ${orderId} AND user_id = ${userId}
			`;
			await transaction`
				INSERT INTO order_events (order_id, status, at)
				VALUES (${orderId}, 'CANCELLED', ${now})
			`;
			return { order_id: orderId, status: "CANCELLED" as const };
		});
	}
}
