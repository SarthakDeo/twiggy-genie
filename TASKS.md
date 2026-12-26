# Plan: submit Sunday 27 December before 10 pm
Times are your local time. **Target submission is 8 pm**; 8 to 10 pm is emergency buffer only.
Where this file and PRD.md differ on scope, this file wins.

Tags: **[YOU]** needs a human. **[AI]** is for the coding agent.

## Tonight (Sat)
- [ ] [YOU] Confirm the brief has unlocked, then create a public GitHub repo
- [ ] [YOU] Create Neon, Render, Google AI Studio and Groq accounts and keys
- [ ] [YOU] Put all docs in the repo root and the unzipped dataset in `data/`
- [ ] [YOU] Add keys to `.env` (never commit it)
- [ ] [YOU] Start the agent on Block 1

## Block 1: skeleton and data (done by 9 am)
- [x] [AI] Read the dataset README; fix SCHEMA.md and field mapping
- [x] [AI] pnpm workspace, TypeScript, Biome, Vitest
- [x] [AI] Hono `/health` and one dummy MCP tool at `/mcp`
- [x] [YOU] Deploy to Render; direct live `/mcp` tools/list check passed
- [x] [AI] Schema, migration, seed

## Block 2: core and auth (done by 12 noon)
- [x] [AI] `POST /api/eval/token`, hashed bearer tokens, signup, login, profile
- [x] [AI] Guardrails (allergen, diet, budget, ₹2,000, closed) with tests
- [x] [AI] Search, menu, cart, preview, transactional place
- [x] [AI] Lazy simulator, track, cancel
- [x] [AI] REST routes in openapi.yaml

## Block 3: MCP (done by 2 pm)
- [x] [AI] 8 tools with input and output schemas
- [x] [AI] Full-order integration test and adversarial guardrail tests
- [ ] [YOU] Redeploy; place a real order from Claude Desktop or Cursor

**Checkpoint 2 pm:** a full order works on the live URL. If not, fix that before anything else.

## Block 4: Genie (done by 5 pm)
- [ ] [AI] Chat on the MCP tools, streaming, visible tool calls, live cart panel
- [ ] [AI] Confirmation gate, one clarifying question, multi-turn edits
- [ ] [AI] Plain, clean UI for login, profile, chat
- [ ] [YOU] Try 10 messages by hand, including "no peanuts" and "yes but make it two"

## Block 5: evals (start by 3 pm, finish by 6 pm)
- [ ] [AI] Runner for at least 25 intents with throttle, resume and all metrics
- [ ] [YOU] Run it early: free LLM limits can stall it
- [ ] [AI] Fix the worst failures and rerun
- [ ] [AI] Put the real results in the README

## Block 6: bonus (6 to 7 pm, only if Blocks 1-5 are done)
- [ ] [AI] Voice input and output with browser speech APIs
- [ ] [YOU] Test it on the live site in Chrome

## Block 7: ship (7 to 8 pm, feature freeze)
- [ ] [AI] README (setup, test token, client configs, evals, limits), ARCHITECTURE.md
- [ ] [YOU] Set up an external uptime ping on `/health` every 10 minutes
- [ ] [YOU] Smoke test: eval token, then a full order on the live URL
- [ ] [YOU] Check the repo is public and contains no secrets
- [ ] [YOU] **Submit by 8 pm**

## Cut in this order if late
1. Voice bonus
2. UI polish
3. Signup UI extras (keep working signup and login)
4. Evals beyond 25

**Not doing:** G2 memory, G3 live push, Hinglish testing, group orders.
**Never cut:** guardrails, MCP tools, live deployment, eval token, honest eval numbers.

## Test token
```bash
curl -X POST $BASE_URL/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"<dataset city>","budget":500}'
```
