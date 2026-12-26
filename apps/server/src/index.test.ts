import { describe, expect, it } from "vitest";
import { configSchema, parseConfig } from "./config.js";

describe("application configuration", () => {
	it("accepts the configured Google model", () => {
		const result = configSchema.safeParse({
			LLM_PROVIDER: "google",
			LLM_MODEL: "gemini-3.5-flash-lite",
		});

		expect(result.success).toBe(true);
	});

	it("rejects a clock override in production", () => {
		const result = configSchema.safeParse({
			NODE_ENV: "production",
			CLOCK_OVERRIDE: "2026-12-26T00:00:00Z",
		});

		expect(result.success).toBe(false);
	});

	it("does not include environment values in configuration errors", () => {
		expect(() =>
			parseConfig({
				LLM_PROVIDER: "invalid-provider",
				GOOGLE_GENERATIVE_AI_API_KEY: "private-value",
			}),
		).toThrow("LLM_PROVIDER");
	});
});
