import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import postgres from "postgres";
import { createAuthRoutes, resolveMcpToken } from "./auth-routes.js";
import { createChatRoutes } from "./chat-routes.js";
import { createCommerceRoutes } from "./commerce-routes.js";
import { parseConfig } from "./config.js";
import { createCommerceMcpServer } from "./mcp-tools.js";

const config = parseConfig(process.env);
if (!config.DATABASE_URL) {
	throw new Error("DATABASE_URL is required");
}
const sql = postgres(config.DATABASE_URL);

const mcpHandler = createMcpHandler(({ authInfo }) => {
	const userId = authInfo?.clientId;
	if (!userId) {
		throw new Error("Authenticated MCP user context is missing");
	}
	return createCommerceMcpServer(sql, config, userId);
});

const app = createMcpHonoApp({
	host: "0.0.0.0",
});

app.get("/health", (c) => c.json({ status: "ok" }));
app.route("/", createAuthRoutes(sql, config));
app.route("/", createCommerceRoutes(sql, config));
app.route("/", createChatRoutes(sql, config));
app.all("/mcp", async (c: Context) => {
	const authorization = c.req.header("authorization") ?? "";
	const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
	if (!match?.[1]) {
		c.header("WWW-Authenticate", "Bearer");
		return c.json(
			{ code: "UNAUTHORIZED", message: "A valid bearer token is required" },
			401,
		);
	}

	const authInfo = await resolveMcpToken(sql, match[1]);
	if (!authInfo) {
		c.header("WWW-Authenticate", "Bearer");
		return c.json(
			{ code: "UNAUTHORIZED", message: "A valid bearer token is required" },
			401,
		);
	}

	return mcpHandler.fetch(c.req.raw, {
		parsedBody: c.get("parsedBody"),
		authInfo: {
			token: match[1],
			clientId: authInfo.userId,
			scopes: ["mcp"],
			expiresAt: authInfo.expiresAt,
		},
	});
});
app.use(
	"/*",
	serveStatic({
		root: fileURLToPath(new URL("../../web/dist", import.meta.url)),
	}),
);
app.onError((error, c) => {
	console.error("Unhandled request error", error.message);
	return c.json(
		{ code: "INTERNAL_ERROR", message: "Internal server error" },
		500,
	);
});

serve({ fetch: app.fetch, port: config.PORT });

console.log(`Twiggy Genie listening on http://0.0.0.0:${config.PORT}`);
