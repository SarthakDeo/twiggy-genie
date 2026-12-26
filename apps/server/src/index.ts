import { serve } from "@hono/node-server";
import { createMcpHonoApp } from "@modelcontextprotocol/hono";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { Context } from "hono";
import * as z from "zod/v4";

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
app.all("/mcp", (c: Context) =>
	mcpHandler.fetch(c.req.raw, { parsedBody: c.get("parsedBody") }),
);

const port = Number(process.env.PORT ?? "3000");

serve({ fetch: app.fetch, port });

console.log(`Twiggy Genie listening on http://0.0.0.0:${port}`);
