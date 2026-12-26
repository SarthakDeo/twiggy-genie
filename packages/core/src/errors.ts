export type AppErrorCode =
	| "UNAUTHORIZED"
	| "NOT_FOUND"
	| "VALIDATION_ERROR"
	| "ALLERGEN_BLOCKED"
	| "DIET_BLOCKED"
	| "BUDGET_EXCEEDED"
	| "RESTAURANT_CLOSED"
	| "DISH_UNAVAILABLE"
	| "CART_EMPTY"
	| "RESTAURANT_CONFLICT"
	| "CONFIRMATION_INVALID"
	| "CONFIRMATION_EXPIRED"
	| "CONFIRMATION_USED"
	| "CART_CHANGED"
	| "CANNOT_CANCEL"
	| "RATE_LIMITED";

export class AppError extends Error {
	constructor(
		readonly code: AppErrorCode,
		message: string,
		readonly details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "AppError";
	}
}
