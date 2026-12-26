import { z } from "zod";

export const restaurantSeedSchema = z.object({
	id: z.string(),
	name: z.string(),
	city: z.string(),
	cuisine: z.string(),
	description: z.string(),
	lat: z.number(),
	lng: z.number(),
	rating: z.number(),
	open_hours: z.string(),
	is_open: z.boolean(),
	price_band: z.number().int(),
});

export const dishSeedSchema = z.object({
	id: z.string(),
	restaurant_id: z.string(),
	name: z.string(),
	veg_type: z.enum(["veg", "egg", "nonveg"]),
	jain_friendly: z.boolean(),
	spice_level: z.number().int().min(0).max(5),
	allergens: z.array(z.string()),
	price: z.number().int().nonnegative(),
	prep_minutes: z.number().int().positive(),
	rating: z.number(),
});
