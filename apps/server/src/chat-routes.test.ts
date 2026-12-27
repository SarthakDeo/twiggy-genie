import { describe, expect, it } from "vitest";
import {
	isContextlessEditRequest,
	isExplicitApproval,
	isVagueFoodRequest,
	sanitizePreviewOutput,
} from "./chat-routes.js";

describe("Genie confirmation and clarification rules", () => {
	it("accepts only explicit approval phrases and rejects an edit disguised as yes", () => {
		expect(isExplicitApproval("Yes")).toBe(true);
		expect(isExplicitApproval("confirm")).toBe(true);
		expect(isExplicitApproval("Yes but make it two")).toBe(false);
		expect(isExplicitApproval("sure")).toBe(false);
	});

	it("recognizes a vague food request without classifying a constrained request as vague", () => {
		expect(isVagueFoodRequest("Order food")).toBe(true);
		expect(isVagueFoodRequest("Can I get dinner?")).toBe(true);
		expect(isVagueFoodRequest("something nice")).toBe(true);
		expect(isVagueFoodRequest("Find a mild veg dinner under ₹500")).toBe(false);
	});

	it("asks for context before applying an edit to a new chat", () => {
		expect(isContextlessEditRequest("make it two")).toBe(true);
		expect(isContextlessEditRequest("remove that")).toBe(true);
		expect(isContextlessEditRequest("find a paneer dish")).toBe(false);
	});

	it("does not expose the server-held confirmation id in chat output", () => {
		expect(
			sanitizePreviewOutput({
				status: "ready",
				confirmation_id: "4f4f1b18-f0eb-4bc4-a4a0-75ac2e15e6ca",
				expires_at: "2026-12-27T18:00:00Z",
			}),
		).toEqual({
			status: "ready",
			expires_at: "2026-12-27T18:00:00Z",
		});
	});
});
