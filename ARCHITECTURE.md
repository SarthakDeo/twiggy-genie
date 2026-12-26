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
  G --> L[LLM: Gemini, Groq fallback]
```

**Rule:** all business logic and guardrails live in `packages/core`. REST and MCP are thin adapters, so they cannot disagree.

## 2. Stack
| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), Node 22, pnpm workspaces | One language, shared types |
| HTTP | Hono | Small, streams well |
| MCP | Official SDK **v2**: `@modelcontextprotocol/server`, `/client`, `/node` | Current stable line |
| Validation | Zod 4 | Required by SDK v2; one schema for REST and MCP |
| DB | Neon Postgres + Drizzle | Free, typed SQL, migrations |
| Agent | Vercel AI SDK | Streaming and tool calls, swappable providers |
| LLM | Gemini Flash / Flash-Lite, Groq as fallback | Free tiers; model id comes from env |
| UI | React + Vite + CSS, served by the same service | No CORS or cross-site cookie problems |
| Tests | Vitest | |
| Lint/format | Biome | One tool |
| Hosting | Render free web service + Neon | $0 |
| CI | GitHub Actions | |

Pin exact versions in the lockfile. Do not copy SDK v1 examples (`@modelcontextprotocol/sdk`); that is the maintenance line.

## 3. Folder structure
```
twiggy-genie/
├─ apps/
│  ├─ server/src/
│  │  ├─ index.ts
│  │  ├─ http/        # REST routes, auth, eval token, SSE
│  │  ├─ mcp/         # server factory, bearer auth, tools/*.ts
│  │  ├─ genie/       # orchestrator, prompt, confirm-gate, mcp-client
│  │  └─ simulator/
│  └─ web/src/        # chat, cart panel, tool trace, profile, login
├─ packages/
│  ├─ core/src/       # guardrails/, search/, cart/, orders/, eta.ts, errors.ts
│  ├─ db/             # schema.ts, migrations/, seed.ts
│  └─ contracts/      # Zod schemas
├─ evals/             # run.ts, intents mapping, results/
├─ data/              # dataset
└─ docs: README.md, PRD.md, ARCHITECTURE.md, SCHEMA.md, openapi.yaml, AGENTS.md, TASKS.md
```

## 4. Data flows

### 4.1 MCP request
1. Client sends `POST /mcp` with `Authorization: Bearer <token>`.
2. Middleware hashes the token, loads the user, else 401.
3. `createMcpHandler(factory)` builds a fresh server for this user. The default stateless legacy mode also serves 2025-era clients.
4. The tool calls `core`; the result returns as `structuredContent` plus a short text summary.

`user_id` comes **only** from the token, never from tool arguments. No session state is kept; carts and confirmations are in Postgres.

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
`eta_min = prep_min + ceil(haversine_km / 20 * 60)`, with 20 km/h configurable. Cart ETA uses the slowest item. Without coordinates, use the city centre (mean of that city's restaurants). Replace with the dataset's rule if its README gives one.

## 7. Simulator (and why it is lazy)
At placement, store the due time of every transition. Status is advanced from those timestamps on any read. A ticker runs **only while active orders exist**, to push SSE updates. `SIM_SPEED` compresses time for demos.

A constant DB poll would stop Neon from sleeping. The free plan gives 100 CU-hours a month, and 0.25 CU running all month is about 180. For the same reason `/health` must not query the database.

## 8. Deployment and third parties
| Service | Use | Catch |
|---|---|---|
| Render | App | Sleeps after 15 idle minutes; wake takes about a minute. Ping `/health` every 10 minutes during grading. 750 free hours cover one service. |
| Neon | Postgres | 1 project, watch CU-hours |
| Gemini / Groq | LLM | Free limits vary by model and account. Check your console. Free Gemini prompts may be used by Google, so use test data only. |
| GitHub Actions | CI, keep-alive | Cron timing is not exact; an external uptime pinger is safer |

## 9. Environment variables
`DATABASE_URL`, `SESSION_SECRET`, `LLM_PROVIDER`, `LLM_MODEL`, `GOOGLE_MODEL`, `GROQ_MODEL`, `GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY`, `PUBLIC_BASE_URL`, `EVAL_ENDPOINT_ENABLED`, `SIM_SPEED`, `CLOCK_OVERRIDE`, `NODE_ENV`, `PORT`.

## 10. Client config (for the README)
Cursor and similar:
```json
{"mcpServers":{"twiggy":{"url":"https://YOUR-APP.onrender.com/mcp",
 "headers":{"Authorization":"Bearer YOUR_TOKEN"}}}}
```
Claude Desktop, via the `mcp-remote` bridge:
```json
{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote",
 "https://YOUR-APP.onrender.com/mcp","--header","Authorization: Bearer YOUR_TOKEN"]}}}
```
Test both early.
