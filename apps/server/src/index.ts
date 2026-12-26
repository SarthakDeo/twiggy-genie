import { serve } from "@hono/node-server";
import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import postgres from "postgres";
import * as z from "zod/v4";
import { createAuthRoutes } from "./auth-routes.js";
import { createCommerceRoutes } from "./commerce-routes.js";
import { parseConfig } from "./config.js";

const config = parseConfig(process.env);
if (!config.DATABASE_URL) {
	throw new Error("DATABASE_URL is required");
}
const sql = postgres(config.DATABASE_URL);

const mcpHandler = createMcpHandler(() => {
	const server = new McpServer({ name: "twiggy-genie", version: "1.0.0" });

	server.registerTool(
		"ping",
		{
			description: "Return a basic server health response.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true },
		},
		async () => ({
			content: [{ type: "text", text: "pong" }],
			structuredContent: { status: "pong" },
		}),
	);

	return server;
});

const app = createMcpHonoApp({
	host: "0.0.0.0",
});

app.get("/health", (c) => c.json({ status: "ok" }));
app.route("/", createAuthRoutes(sql, config));
app.route("/", createCommerceRoutes(sql, config));
app.all("/mcp", (c: Context) =>
	mcpHandler.fetch(c.req.raw, { parsedBody: c.get("parsedBody") }),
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
