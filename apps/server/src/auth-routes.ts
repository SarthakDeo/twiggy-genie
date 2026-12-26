import { createHash, randomBytes } from "node:crypto";
import {
	credentialsSchema,
	evalProfileSchema,
	type ProfileInput,
	profileSchema,
	signupSchema,
} from "@twiggy/contracts";
import * as argon2 from "argon2";
import { Hono } from "hono";
import type postgres from "postgres";
import type { AppConfig } from "./config.js";

type Sql = ReturnType<typeof postgres>;

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MCP_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const GENIE_TTL_MS = 5 * 60 * 1000;
const EVAL_WINDOW_MS = 60 * 1000;
const EVAL_MAX_PER_WINDOW = 60;

type EvalWindow = { openedAt: number; count: number };

export function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

export async function hashPassword(password: string): Promise<string> {
	return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(
	passwordHash: string,
	password: string,
): Promise<boolean> {
	return argon2.verify(passwordHash, password);
}

export async function resolveTokenUser(
	sql: Sql,
	token: string,
	kind: "mcp" | "session",
): Promise<string | null> {
	const [record] = await sql<{ user_id: string }[]>`
		SELECT user_id
		FROM auth_tokens
		WHERE token_hash = ${hashToken(token)}
			AND kind = ${kind}
			AND revoked_at IS NULL
			AND expires_at > now()
		LIMIT 1
	`;

	return record?.user_id ?? null;
}

export async function resolveMcpToken(
	sql: Sql,
	token: string,
): Promise<{ userId: string; expiresAt: number } | null> {
	const [record] = await sql<{ user_id: string; expires_at: Date }[]>`
		SELECT user_id, expires_at
		FROM auth_tokens
		WHERE token_hash = ${hashToken(token)}
			AND kind IN ('mcp', 'genie')
			AND revoked_at IS NULL
			AND expires_at > now()
		LIMIT 1
	`;

	if (!record) {
		return null;
	}
	return {
		userId: record.user_id,
		expiresAt: Math.floor(record.expires_at.getTime() / 1000),
	};
}

export async function issueGenieToken(
	sql: Sql,
	userId: string,
): Promise<string> {
	const token = createRawToken();
	await sql`
		INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
		VALUES (${userId}, 'genie', ${hashToken(token)}, ${new Date(Date.now() + GENIE_TTL_MS)})
	`;
	return token;
}

export async function revokeGenieToken(sql: Sql, token: string): Promise<void> {
	await sql`
		UPDATE auth_tokens
		SET revoked_at = now()
		WHERE token_hash = ${hashToken(token)}
			AND kind = 'genie'
			AND revoked_at IS NULL
	`;
}

function createRawToken(): string {
	return randomBytes(32).toString("base64url");
}

function getCookie(
	cookieHeader: string | undefined,
	cookieName: string,
): string | null {
	if (!cookieHeader) {
		return null;
	}

	for (const entry of cookieHeader.split(";")) {
		const separator = entry.indexOf("=");
		if (separator >= 0 && entry.slice(0, separator).trim() === cookieName) {
			return entry.slice(separator + 1).trim();
		}
	}

	return null;
}

async function readJson(request: Request): Promise<unknown> {
	try {
		return await request.json();
	} catch (error) {
		if (error instanceof SyntaxError) {
			return null;
		}
		throw error;
	}
}

function profileValues(profile: ProfileInput) {
	return {
		name: profile.name ?? null,
		address: profile.address ?? null,
		city: profile.city,
		lat: profile.lat ?? null,
		lng: profile.lng ?? null,
		diet: profile.diet,
		allergens: profile.allergens,
		budget: profile.budget_inr,
	};
}

function sessionCookie(token: string, config: AppConfig): string {
	const secure = config.NODE_ENV === "production" ? "; Secure" : "";
	return `tw_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`;
}

async function issueSession(sql: Sql, userId: string): Promise<string> {
	const token = createRawToken();
	await sql`
		INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
		VALUES (${userId}, 'session', ${hashToken(token)}, ${new Date(Date.now() + SESSION_TTL_MS)})
	`;
	return token;
}

export async function resolveSessionUser(
	sql: Sql,
	request: Request,
): Promise<string | null> {
	const token = getCookie(
		request.headers.get("cookie") ?? undefined,
		"tw_session",
	);
	if (!token) {
		return null;
	}
	return resolveTokenUser(sql, token, "session");
}

export function createAuthRoutes(sql: Sql, config: AppConfig): Hono {
	const routes = new Hono();
	let evalWindow: EvalWindow = { openedAt: 0, count: 0 };

	routes.post("/api/eval/token", async (c) => {
		if (!config.EVAL_ENDPOINT_ENABLED) {
			return c.json({ code: "NOT_FOUND", message: "Not found" }, 404);
		}

		const now = Date.now();
		if (now - evalWindow.openedAt >= EVAL_WINDOW_MS) {
			evalWindow = { openedAt: now, count: 0 };
		}
		if (evalWindow.count >= EVAL_MAX_PER_WINDOW) {
			return c.json(
				{
					code: "RATE_LIMITED",
					message: "Too many evaluation tokens requested",
				},
				429,
			);
		}
		evalWindow.count += 1;

		const parsed = evalProfileSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid evaluation profile" },
				422,
			);
		}

		const token = createRawToken();
		const profile = parsed.data;
		await sql.begin(async (transaction) => {
			const [user] = await transaction<{ id: string }[]>`
				INSERT INTO users (is_eval)
				VALUES (true)
				RETURNING id
			`;
			if (!user) {
				throw new Error("Failed to create evaluation user");
			}

			await transaction`
				INSERT INTO profiles (user_id, city, diet, allergens, budget_inr)
				VALUES (
					${user.id},
					${profile.city},
					${profile.diet},
					${profile.allergens},
					${profile.budget ?? 500}
				)
			`;
			await transaction`
				INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
				VALUES (${user.id}, 'mcp', ${hashToken(token)}, ${new Date(Date.now() + MCP_TTL_MS)})
			`;
		});

		return c.json({ token });
	});

	routes.post("/api/auth/signup", async (c) => {
		const parsed = signupSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid signup details" },
				422,
			);
		}

		const input = parsed.data;
		const passwordHash = await hashPassword(input.password);
		const sessionToken = createRawToken();
		const profile = profileValues(input);
		const user = await sql.begin(async (transaction) => {
			const [created] = await transaction<{ id: string }[]>`
				INSERT INTO users (email, password_hash)
				VALUES (${input.email}, ${passwordHash})
				ON CONFLICT (email) DO NOTHING
				RETURNING id
			`;
			if (!created) {
				return null;
			}

			await transaction`
				INSERT INTO profiles (user_id, name, address, city, lat, lng, diet, allergens, budget_inr)
				VALUES (
					${created.id}, ${profile.name}, ${profile.address}, ${profile.city},
					${profile.lat}, ${profile.lng}, ${profile.diet}, ${profile.allergens}, ${profile.budget}
				)
			`;
			await transaction`
				INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
				VALUES (
					${created.id}, 'session', ${hashToken(sessionToken)},
					${new Date(Date.now() + SESSION_TTL_MS)}
				)
			`;
			return created;
		});

		if (!user) {
			return c.json(
				{ code: "CONFLICT", message: "Email is already registered" },
				409,
			);
		}

		c.header("Set-Cookie", sessionCookie(sessionToken, config));
		return c.json({ id: user.id }, 201);
	});

	routes.post("/api/auth/login", async (c) => {
		const parsed = credentialsSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid login details" },
				422,
			);
		}

		const [user] = await sql<{ id: string; password_hash: string | null }[]>`
			SELECT id, password_hash
			FROM users
			WHERE email = ${parsed.data.email}
			LIMIT 1
		`;
		if (
			!user?.password_hash ||
			!(await verifyPassword(user.password_hash, parsed.data.password))
		) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Invalid email or password" },
				401,
			);
		}

		const token = await issueSession(sql, user.id);
		c.header("Set-Cookie", sessionCookie(token, config));
		return c.json({ ok: true });
	});

	routes.post("/api/auth/logout", async (c) => {
		const token = getCookie(c.req.header("cookie"), "tw_session");
		if (token) {
			await sql`
				UPDATE auth_tokens
				SET revoked_at = now()
				WHERE token_hash = ${hashToken(token)}
					AND kind = 'session'
					AND revoked_at IS NULL
			`;
		}

		const secure = config.NODE_ENV === "production" ? "; Secure" : "";
		c.header(
			"Set-Cookie",
			`tw_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,
		);
		return c.body(null, 204);
	});

	routes.get("/api/profile", async (c) => {
		const userId = await resolveSessionUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		const [profile] = await sql`
			SELECT name, address, city, lat, lng, diet, allergens, budget_inr
			FROM profiles
			WHERE user_id = ${userId}
			LIMIT 1
		`;
		if (!profile) {
			return c.json({ code: "NOT_FOUND", message: "Profile not found" }, 404);
		}

		return c.json(profile);
	});

	routes.put("/api/profile", async (c) => {
		const userId = await resolveSessionUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		const parsed = profileSchema.safeParse(await readJson(c.req.raw));
		if (!parsed.success) {
			return c.json(
				{ code: "VALIDATION_ERROR", message: "Invalid profile" },
				422,
			);
		}
		const profile = profileValues(parsed.data);

		const [updated] = await sql`
			UPDATE profiles
			SET name = ${profile.name},
				address = ${profile.address},
				city = ${profile.city},
				lat = ${profile.lat},
				lng = ${profile.lng},
				diet = ${profile.diet},
				allergens = ${profile.allergens},
				budget_inr = ${profile.budget},
				updated_at = now()
			WHERE user_id = ${userId}
			RETURNING user_id
		`;
		if (!updated) {
			return c.json({ code: "NOT_FOUND", message: "Profile not found" }, 404);
		}

		return c.json({ ok: true });
	});

	routes.post("/api/tokens", async (c) => {
		const userId = await resolveSessionUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		const token = createRawToken();
		const [record] = await sql`
			INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at)
			VALUES (${userId}, 'mcp', ${hashToken(token)}, ${new Date(Date.now() + MCP_TTL_MS)})
			RETURNING id, expires_at
		`;
		if (!record) {
			throw new Error("Failed to create MCP token");
		}
		return c.json({ id: record.id, token, expires_at: record.expires_at }, 201);
	});

	routes.delete("/api/tokens/:id", async (c) => {
		const userId = await resolveSessionUser(sql, c.req.raw);
		if (!userId) {
			return c.json(
				{ code: "UNAUTHORIZED", message: "Authentication required" },
				401,
			);
		}

		const [revoked] = await sql`
			UPDATE auth_tokens
			SET revoked_at = now()
			WHERE id = ${c.req.param("id")}
				AND user_id = ${userId}
				AND kind = 'mcp'
				AND revoked_at IS NULL
			RETURNING id
		`;
		if (!revoked) {
			return c.json({ code: "NOT_FOUND", message: "Token not found" }, 404);
		}
		return c.body(null, 204);
	});

	return routes;
}
