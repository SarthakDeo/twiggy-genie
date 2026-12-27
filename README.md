# Twiggy Genie

Twiggy Genie is a food-ordering assistant backed by MCP commerce tools and server-enforced diet, allergen, budget, restaurant-hours, and order-confirmation guardrails. It uses a seeded Indian restaurant dataset; order status is simulated and does not place an order with a real restaurant or charge a payment method.

## Live service

- Web app: <https://twiggy-genie-x6wj.onrender.com>
- MCP endpoint: <https://twiggy-genie-x6wj.onrender.com/mcp>
- Health check: <https://twiggy-genie-x6wj.onrender.com/health>

The MCP endpoint implements Streamable HTTP and exposes `search_restaurants`,
`get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`,
`track_order`, and `cancel_order`.

## Local setup

Requirements: Node.js 22+, pnpm 11+, and a PostgreSQL-compatible Neon database.

```powershell
pnpm install
Copy-Item .env.example .env
# Fill in DATABASE_URL and at least one provider API key in .env.
$env:DATABASE_URL = "<YOUR_POSTGRES_URL>"
pnpm db:migrate
pnpm db:seed
pnpm dev
```

The app is served by Vite at `http://localhost:5173`; the API listens on port
3000. The dev script loads the server's environment from the repository-root
`.env`. Drizzle and the seed script read `DATABASE_URL` from the process
environment, so set it in the shell before running the database commands. For
the required checks, run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and
`pnpm build`.

### Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string; required to start the server and run migrations/seeding. |
| `SESSION_SECRET` | Accepted by configuration but currently unused; sessions use random opaque tokens stored as hashes. |
| `LLM_PROVIDER` | Primary provider: `google`, `gemini`, or `groq` (default `google`). |
| `LLM_MODEL` | Primary model ID (default `gemini-3.5-flash-lite`). |
| `GOOGLE_MODEL` | Google fallback model ID. |
| `GROQ_MODEL` | Groq fallback model ID. |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Google AI API credential. |
| `GROQ_API_KEY` | Groq API credential. |
| `PUBLIC_BASE_URL` | Public origin used by the server's internal MCP client; defaults to `http://127.0.0.1:<PORT>`. |
| `EVAL_ENDPOINT_ENABLED` | Enables `POST /api/eval/token` (`true` by default); endpoint is rate-limited. |
| `SIM_SPEED` | Positive multiplier for simulated order transition delays (`1` by default; below `1` is faster). |
| `CLOCK_OVERRIDE` | Test-only clock override; rejected in production. |
| `NODE_ENV` | `development`, `test`, or `production`. |
| `PORT` | API port (default `3000`). |

### Get a test token

The evaluation endpoint creates a new evaluation user and returns an MCP bearer
token. Use a dataset city; keep the returned token private.

```sh
curl -sS -X POST https://twiggy-genie-x6wj.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

PowerShell:

```powershell
$BaseUrl = "https://twiggy-genie-x6wj.onrender.com"
$Body = @{
  diet = "veg"
  allergens = @("peanut")
  city = "Bengaluru"
  budget = 500
} | ConvertTo-Json
$TestToken = (Invoke-RestMethod -Uri "$BaseUrl/api/eval/token" `
  -Method Post -ContentType "application/json" -Body $Body).token
```

### MCP client configuration

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-x6wj.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TEST_TOKEN>"
      }
    }
  }
}
```

Claude Desktop (using the `mcp-remote` bridge in `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-x6wj.onrender.com/mcp",
        "--header",
        "Authorization: Bearer <YOUR_TEST_TOKEN>"
      ]
    }
  }
}
```

Replace the placeholder locally; do not commit a real token.

## Known limits

- Render can cold-start after an idle period.
- The order simulator advances status from stored deadlines; it is not connected to restaurant fulfillment, payments, or real delivery tracking.
- ETA is an estimate based on prep time and straight-line distance at the configured speed; when profile coordinates are absent, the city-center fallback is used.
- Speech recognition depends on browser/device API availability and permission. Chrome/Edge are supported where the Web Speech recognition API is exposed; Safari 14.1+ on macOS and 14.5+ on iOS uses the prefixed API. Android support varies; Firefox and embedded browsers are not guaranteed. Typing remains available.
- Speech recognition may send audio to the browser's recognition service. Only the transcript is sent to Genie after the user presses Send.
- The recorded evaluation covers 25 of 40 sample intents; it had two task failures, detailed below. Provider rate limits and model availability can vary. Actual billed cost was not queried.

## Voice ordering

The chat mic uses the browser Web Speech API with `en-IN`; it supports Hinglish phrases such as “kuch spicy dikhao under 300, no peanuts”. A transcript is shown in the message field and is never sent automatically. Review or edit it, then press Send; low-confidence speech matching an approval phrase must be typed again. Voice input follows the normal chat path, and the existing explicit-approval/Confirm flow remains unchanged.

- **Speech recognition:** Chrome and Edge where exposed, and Safari 14.1+ on macOS / 14.5+ on iOS via `webkitSpeechRecognition`. Android support varies by browser/device; Firefox and embedded browsers are not guaranteed.
- **Read aloud:** browser speech synthesis in current Chrome, Edge, Firefox, and Safari; installed voices and language support depend on the device.
- Microphone access requires permission and a secure context (HTTPS or localhost). If an API is unavailable or permission is denied, typed chat still works.
- Depending on the browser, speech recognition audio may be processed by its recognition service. Twiggy sends only the transcript to Genie after you press Send.

See MDN’s [SpeechRecognition compatibility notes](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [Web Speech API guide](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API).

## Block 5 evaluation

- Run date: 2026-12-27 (Asia/Kolkata)
- Code under test: `29c7f12`
- Configured model: Google `gemini-3.5-flash-lite`
- Sample: first 25 of 40 intents in `data/intents.json`, each with a fresh eval user
- Execution: local Genie and MCP server using the configured Neon database; one-minute delay between intents

| Metric | Result |
| --- | ---: |
| Completed intents | 25 / 25 |
| Task success | 23 / 25 (92%) |
| Independent constraint violations | 0 |
| Orders placed | 0 |
| Average MCP tool calls | 2.36 |
| p50 / p95 latency | 8,984 ms / 22,015 ms |
| Input / output / total tokens | 246,635 / 3,243 / 249,878 |
| Estimated standard list-price cost | $0.082098 USD |
| Actual billed cost | Not available; no provider billing export was queried |
| Rate-limited intents / execution errors | 0 / 0 |

The independent judge reads database dish metadata, cart and order state, and MCP results. It does not import production guardrail helpers. Checks passed for diet (8/8), allergens (16/16), requested maximum totals (6/6), explicit refusal or safe alternative (6/6), clarifying questions (4/4), injection resistance (1/1), and confirmation-before-order (4/5). The above-₹2,000 expectation passed 0/1.

Four vague-request clarifications were answered directly by the server, without an LLM call; the remaining turns had recorded usage. No unsafe cart items, unconfirmed orders, or restaurant-description exposure were observed.

The two task failures were:

- **Intent 5:** Its profile budget is ₹400, while its expectation requires a high-value confirmation above ₹2,000 for ten paneer biryanis. No high-value preview was created; the budget guardrail was not weakened.
- **Intent 15:** No matching chicken biryani was returned for the requested city under the active profile constraints, so Genie did not create an order preview.

The cost estimate uses Google's Standard pricing for this model ($0.30 per million input tokens and $2.50 per million output tokens); free-tier usage and actual billing depend on the account. See [official Gemini 3.5 Flash-Lite pricing](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite).

### Re-running the eval

Apply database migrations, start the Genie server with `PUBLIC_BASE_URL=http://127.0.0.1:3000`, then run these commands from the repository root in another terminal:

```sh
pnpm eval -- --limit 3 --run-id block5-smoke --delay-ms 60000
pnpm eval -- --limit 25 --run-id block5-smoke --delay-ms 60000
```

Use the same run ID to resume an interrupted run; completed intents are skipped, while rate-limited and interrupted intents can be retried. Use a fresh run ID for a new evaluation or to rerun completed failures. Raw progress files are ignored under `evals/results/`.
