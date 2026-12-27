# Architecture

## 1. Overview
One TypeScript service, one database, one URL.

```mermaid
flowchart LR
  B[Browser: Genie UI] -->|cookie, SSE| S
  X[Claude Desktop / Cursor / Inspector / tests] -->|Bearer, /mcp| S
  subgraph S[Node service on Render]
    W[Web + auth routes]
    G[Genie agent]
    M[MCP server]
    C[core: domain + guardrails]
    SIM[Order simulator]
    G -->|MCP client over HTTP| M
    W --> C
    M --> C
    SIM --> C
  end
  C --> DB[(Neon Postgres)]
  G --> L[LLM: configured Google/Groq primary and fallback]
```

**Rule:** `packages/core` owns shared guardrail decisions; `commerce-service.ts` owns persistence and orchestration. REST and MCP both call that service.

## 2. Stack
| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), Node 22, pnpm workspaces | One language, shared types |
| HTTP | Hono | Small, streams well |
| MCP | MCP SDK v2 server + Hono adapter; Vercel AI SDK MCP client | Streamable HTTP |
| Validation | Zod 4 | Required by SDK v2; one schema for REST and MCP |
| DB | Neon Postgres + Drizzle | Typed SQL and migrations |
| Agent | Vercel AI SDK | Streaming and tool calls, swappable providers |
| LLM | Google Gemini default, with Groq fallback; either provider can be primary | Provider and model IDs come from env |
| UI | React + Vite + CSS, served by the same service | No CORS or cross-site cookie problems |
| Tests | Vitest | |
| Lint/format | Biome | One tool |
| Hosting | Render web service + Neon | Live URL is documented in README.md |

Pin exact versions in the lockfile. The MCP server uses SDK v2 packages; the web Genie uses the Vercel AI SDK MCP client.

## 3. Folder structure
```
twiggy-genie/
├─ apps/
│  ├─ server/src/
│  │  ├─ index.ts             # Hono app, /health, /mcp, static web
│  │  ├─ auth-routes.ts       # eval token, signup, login, MCP token
│  │  ├─ commerce-routes.ts   # REST commerce API
│  │  ├─ commerce-service.ts  # shared commerce and order simulator
│  │  ├─ mcp-tools.ts         # eight MCP tools
│  │  ├─ chat-routes.ts       # streamed Genie turns and confirmation gate
│  │  └─ config.ts
│  └─ web/src/                # React chat, cart, order, profile, voice
├─ packages/
│  ├─ core/src/       # guardrails/, search/, cart/, orders/, eta.ts, errors.ts
│  ├─ db/             # schema.ts, migrations/, seed.ts
│  └─ contracts/      # Zod schemas
├─ evals/             # runner, judge, intents, results/
├─ data/              # restaurant/dish dataset and intents
└─ docs: README.md, PRD.md, ARCHITECTURE.md, SCHEMA.md, openapi.yaml, AGENTS.md, TASKS.md
```

## 4. Data flows

### 4.1 MCP request
1. Client sends `POST /mcp` with `Authorization: Bearer <token>`.
2. Middleware hashes the token, loads the user, else 401.
3. The bearer middleware resolves the user and supplies that identity to a fresh per-request MCP server.
4. The tool calls the shared commerce service and core guardrails; the result returns as `structuredContent` plus a short text summary.

`user_id` comes **only** from the token, never from tool arguments. The `/mcp` endpoint uses Streamable HTTP; carts and confirmations are persisted in Postgres.

### 4.2 Ordering
```mermaid
sequenceDiagram
  participant U as User
  participant G as Genie
  participant M as MCP
  U->>G: spicy, under ₹300, 30 min, no peanuts, veg
  G->>M: search_restaurants(limits)
  G->>M: get_menu
  G->>M: add_to_cart(limits)
  G->>M: preview_order
  M-->>G: confirmation_id, total, ETA, expiry
  G-->>U: preview card, "Place it?"
  U->>G: yes
  G->>M: place_order(confirmation_id)
  M-->>G: order_id PLACED
```

### 4.3 Genie confirmation gate (code, not prompt)
- The server stores the pending confirmation id with the chat turn in which the preview was shown.
- `place_order` runs only if the **next user message** is an explicit yes (strict allow-list: yes, confirm, haan, place it) or the Confirm button.
- "Yes but make it two" is an edit, not a yes.
- The model never receives the confirmation id. The server reads it from chat state and serializes placement against edits.
- The server, not the model, supplies `confirm_high_value` after an explicit yes to the preceding high-value warning.

### 4.4 Clarifying questions
Ask only when a missing detail changes the order (for example "order food"). The web Genie asks one deterministic question for a vague request, then uses the reply and saved profile without asking it again.

## 5. Guardrail layers
| Where | Check |
|---|---|
| search / get_menu | Blocked dishes are removed; each result set reports how many were hidden |
| add_to_cart | Diet, allergen, open, one restaurant, budget |
| preview_order | Everything again, plus high-value rule |
| place_order | Everything again, plus confirmation, cart version, same transaction |

**Injection defence:** descriptions are never selected into tool output. Names are length-capped and stripped of control characters and markup. Guardrails do not depend on the model behaving.

**Fail closed:** unknown allergen or diet data means blocked for users with that restriction.

## 6. ETA
`eta_min = prep_min + ceil(haversine_km / 20 * 60)`, using 20 km/h. Cart ETA uses the slowest item. Without coordinates, use the city centre (mean of that city's restaurants), consistent with the dataset's ETA rule.

## 7. Simulator (and why it is lazy)
At placement, store due times for each transition. Status advances from those timestamps when the order is read through REST or `track_order`; the web client polls the latest order every 10 seconds until it reaches a terminal state. `SIM_SPEED` scales the transition delays.

`/health` is a liveness check and does not query the database.

## 8. Deployment and third parties
| Service | Use | Catch |
|---|---|---|
| Render | App | Idle services can cold-start; no uptime pinger is part of the application. |
| Neon | Postgres | 1 project, watch CU-hours |
| Gemini / Groq | LLM | Provider availability and quotas vary. Requests leave the app for the configured provider; use test data. |

## 9. Environment variables
`DATABASE_URL`, `SESSION_SECRET` (accepted but currently unused), `LLM_PROVIDER`, `LLM_MODEL`, `GOOGLE_MODEL`, `GROQ_MODEL`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY`, `PUBLIC_BASE_URL`, `EVAL_ENDPOINT_ENABLED`, `SIM_SPEED`, `CLOCK_OVERRIDE`, `NODE_ENV`, `PORT`.

## 10. Client config (for the README)
Cursor and similar:
```json
{"mcpServers":{"twiggy":{"url":"https://twiggy-genie-x6wj.onrender.com/mcp",
 "headers":{"Authorization":"Bearer <YOUR_TEST_TOKEN>"}}}}
```
Claude Desktop, via the `mcp-remote` bridge:
```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote",
 "https://twiggy-genie-x6wj.onrender.com/mcp","--header","Authorization: Bearer <YOUR_TEST_TOKEN>"]}}}
```
See README.md for local setup, complete client configuration, and test-token commands.
