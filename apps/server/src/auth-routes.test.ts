import { describe, expect, it } from "vitest";
import { hashPassword, hashToken, verifyPassword } from "./auth-routes.js";

describe("authentication credential storage", () => {
	it("hashes passwords with Argon2id and verifies them", async () => {
		const encoded = await hashPassword("test-password-safe");

		expect(encoded.startsWith("$argon2id$")).toBe(true);
		expect(await verifyPassword(encoded, "test-password-safe")).toBe(true);
		expect(await verifyPassword(encoded, "wrong-password")).toBe(false);
	});

	it("hashes bearer tokens instead of storing their raw value", () => {
		const token = "example-unhashed-token";
		const hashed = hashToken(token);

		expect(hashed).not.toBe(token);
		expect(hashed).toMatch(/^[a-f0-9]{64}$/);
	});
});
