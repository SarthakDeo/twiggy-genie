# AGENTS.md
Rules for any coding agent or developer. Read PRD.md, ARCHITECTURE.md and SCHEMA.md first. Work through TASKS.md in order.

## Commands
```bash
pnpm install
pnpm dev                 # server + web
pnpm lint                # biome check .
pnpm lint:fix            # biome check --write .
pnpm typecheck           # tsc -b
pnpm test                # vitest run
pnpm db:generate         # drizzle-kit generate
pnpm db:migrate
pnpm db:seed
pnpm eval                # evals/run.ts
pnpm build
```
Define these scripts in the root `package.json`. A task is done only when `lint`, `typecheck` and `test` pass.

## Style
- TypeScript `strict`. No `any`; use `unknown` and narrow.
- Zod validates every input at the edge. Types come from Zod (`z.infer`).
- `core` has no HTTP, MCP or LLM imports.
- Named exports. Small functions. Pure guardrail functions.
- Throw `AppError(code, message, details)`; adapters map it.
- Inject the clock; no bare `new Date()` in `core`.
- Comments explain why, not what.

## Naming
| Thing | Style | Example |
|---|---|---|
| Files | kebab-case | `confirm-gate.ts` |
| Variables, functions | camelCase | `checkAllergens` |
| Types, components | PascalCase | `CartView` |
| Constants | UPPER_SNAKE | `HIGH_VALUE_INR` |
| DB, JSON fields, tool names | snake_case | `price_inr` |
| Commits | Conventional | `feat(mcp): add preview_order` |

## Never
1. Never rely on a prompt for a safety rule. Enforce it in `core`.
2. Never take `user_id` from a request body or tool argument.
3. Never query a cart, order, chat or confirmation without filtering by user.
4. Never create an order except through `core.placeOrder` with a confirmation.
5. Never return restaurant `description` from a tool or put it in a prompt.
6. Never let stated limits loosen profile diet or allergens.
7. Never treat unknown allergen or diet data as safe.
8. Never let the model alone decide that the user said yes.
9. Never silently drop a user's constraint to get results.
10. Never log or commit tokens, passwords or API keys.
11. Never build SQL by joining strings.
12. Never edit an applied migration.
13. Never poll the database on a permanent timer or from `/health`.
14. Never add `CLOCK_OVERRIDE` behaviour to production.
15. Never use SDK v1 `@modelcontextprotocol/sdk`.
16. Never hard-code dishes, intent texts or expected answers to pass evals.
17. Never weaken or delete a test to make it pass.
18. Never publish eval numbers that were not produced by the script.

## Required tests
Every guardrail has a blocking test and an allowing test. Also: confirmation expired, reused, foreign, cart changed; two parallel `place_order` calls give one order; user isolation; closed restaurant including past midnight.
