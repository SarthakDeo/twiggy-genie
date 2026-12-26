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

export type Diet = z.infer<typeof dietSchema>;
export type ProfileInput = z.infer<typeof profileSchema>;
export type EvalProfileInput = z.infer<typeof evalProfileSchema>;
export type CredentialsInput = z.infer<typeof credentialsSchema>;
export type SignupInput = z.infer<typeof signupSchema>;
