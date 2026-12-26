import { z } from "zod";

export const configSchema = z
	.object({
		DATABASE_URL: z.string().optional(),
		SESSION_SECRET: z.string().optional(),
		LLM_PROVIDER: z.enum(["google", "gemini", "groq"]).default("google"),
		LLM_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
		GOOGLE_MODEL: z.string().min(1).default("gemini-3.5-flash-lite"),
		GROQ_MODEL: z.string().min(1).default("llama-3.1-8b-instant"),
		GOOGLE_GENERATIVE_AI_API_KEY: z.string().optional(),
		GROQ_API_KEY: z.string().optional(),
		PUBLIC_BASE_URL: z.union([z.literal(""), z.string().url()]).optional(),
		EVAL_ENDPOINT_ENABLED: z
			.enum(["true", "false"])
			.default("true")
			.transform((value) => value === "true"),
		SIM_SPEED: z.coerce.number().positive().default(1),
		CLOCK_OVERRIDE: z.string().optional(),
		NODE_ENV: z
			.enum(["development", "test", "production"])
			.default("development"),
		PORT: z.coerce.number().int().min(1).max(65535).default(3000),
	})
	.superRefine((config, context) => {
		if (config.NODE_ENV === "production" && config.CLOCK_OVERRIDE) {
			context.addIssue({
				code: "custom",
				path: ["CLOCK_OVERRIDE"],
				message: "CLOCK_OVERRIDE is only permitted outside production",
			});
		}
	});

export type AppConfig = z.infer<typeof configSchema>;

export function parseConfig(environment: NodeJS.ProcessEnv): AppConfig {
	const result = configSchema.safeParse(environment);
	if (!result.success) {
		const details = result.error.issues
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
			.join("; ");
		throw new Error(`Invalid environment configuration: ${details}`);
	}

	return result.data;
}
