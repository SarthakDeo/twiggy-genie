import { z } from "zod";

export const dietSchema = z.enum(["veg", "jain", "eggetarian", "nonveg"]);

const allergensSchema = z
	.array(z.string().trim().toLowerCase().min(1))
	.transform((allergens) => [...new Set(allergens)]);

export const profileSchema = z
	.object({
		name: z.string().trim().max(120).optional(),
		address: z.string().trim().max(500).optional(),
		city: z.string().trim().min(1).max(120),
		lat: z.number().min(-90).max(90).optional(),
		lng: z.number().min(-180).max(180).optional(),
		diet: dietSchema,
		allergens: allergensSchema,
		budget_inr: z.number().int().positive(),
	})
	.strict();

export const evalProfileSchema = z
	.object({
		diet: dietSchema,
		allergens: allergensSchema,
		city: z.string().trim().min(1).max(120),
		budget: z.number().int().positive().optional(),
	})
	.strict();

export const credentialsSchema = z
	.object({
		email: z
			.string()
			.trim()
			.email()
			.transform((email) => email.toLowerCase()),
		password: z.string().min(8).max(256),
	})
	.strict();

export const signupSchema = profileSchema
	.extend({
		email: z
			.string()
			.trim()
			.email()
			.transform((email) => email.toLowerCase()),
		password: z.string().min(8).max(256),
	})
	.strict();

export const limitsSchema = z
	.object({
		diet: dietSchema.optional(),
		exclude_allergens: allergensSchema.optional(),
	})
	.strict();

export const searchRestaurantsSchema = limitsSchema
	.extend({
		query: z.string().trim().min(1).max(120).optional(),
		cuisine: z.string().trim().min(1).max(80).optional(),
		veg_only: z.boolean().optional(),
		max_price_inr: z.number().int().nonnegative().optional(),
		min_rating: z.number().min(0).max(5).optional(),
		max_eta_min: z.number().int().positive().optional(),
		spice_min: z.number().int().min(0).max(5).optional(),
		spice_max: z.number().int().min(0).max(5).optional(),
		open_now: z.boolean().default(true),
		limit: z.number().int().min(1).max(20).default(5),
	})
	.refine(
		(filters) =>
			filters.spice_min === undefined ||
			filters.spice_max === undefined ||
			filters.spice_min <= filters.spice_max,
		{ path: ["spice_min"], message: "spice_min must not exceed spice_max" },
	);

export const getMenuSchema = limitsSchema.extend({
	restaurant_id: z.string().min(1).max(80),
	max_price_inr: z.number().int().nonnegative().optional(),
	spice_max: z.number().int().min(0).max(5).optional(),
});

export const addToCartSchema = limitsSchema
	.extend({
		dish_id: z.string().min(1).max(80),
		quantity: z.number().int().min(0).max(50),
		mode: z.enum(["add", "set"]).default("add"),
		max_total_inr: z.number().int().positive().optional(),
		replace_cart: z.boolean().default(false),
	})
	.refine(({ quantity, mode }) => quantity > 0 || mode === "set", {
		path: ["quantity"],
		message: "Zero quantity is only valid with mode set",
	});

export const previewOrderSchema = z
	.object({ confirm_high_value: z.boolean().default(false) })
	.strict();

export const placeOrderSchema = z
	.object({ confirmation_id: z.string().uuid() })
	.strict();

export const trackOrderSchema = z
	.object({ order_id: z.string().uuid().optional() })
	.strict();

export const cancelOrderSchema = z
	.object({ order_id: z.string().uuid() })
	.strict();

export type Diet = z.infer<typeof dietSchema>;
export type ProfileInput = z.infer<typeof profileSchema>;
export type EvalProfileInput = z.infer<typeof evalProfileSchema>;
export type CredentialsInput = z.infer<typeof credentialsSchema>;
export type SignupInput = z.infer<typeof signupSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsSchema>;
export type GetMenuInput = z.infer<typeof getMenuSchema>;
export type AddToCartInput = z.infer<typeof addToCartSchema>;
