# PRD: Twiggy Genie

## 1. Problem
A Twiggy user should be able to say "something spicy under ₹300, here in 30 minutes, no peanuts, I'm vegetarian" in any MCP-capable assistant or in Twiggy's own chat, and get it right and safely every time.

The hard part is not chat. It is that **an LLM will sometimes be wrong or be manipulated**, so safety must live in the server, where no prompt can bypass it.

## 2. Product
| Piece | What it is |
|---|---|
| Commerce API | Restaurants, menus, carts, orders, order-status simulator |
| MCP server | Remote, per-user, 8 tools at `/mcp` |
| Genie | Web chat agent that uses the same MCP tools |

## 3. Scoring drives priority
| Area | Points | Priority |
|---|---|---|
| MCP server | 20 | P0 |
| Agent quality | 20 | P0 |
| Commerce API | 15 | P0 |
| Guardrails | 15 | P0 |
| Auth and data model | 10 | P0 |
| Evals | 10 | P0 |
| Engineering | 10 | P0 |
| Bonus | +30 | P1, only after P0 is live |

The hidden tests connect **directly to our MCP server** (15 tasks). Guardrails that exist only in Genie score nothing there.

## 4. Users
- **Diner:** orders through Genie or their own assistant.
- **Grader / automated test:** creates a user with `POST /api/eval/token`, then calls MCP.
- **Developer:** runs seed, tests and evals.

## 5. User stories and acceptance criteria

### M1 Auth and profile
**US1** As a diner, I sign up, log in and save address, city, diet, allergens and default budget.
- [ ] Passwords are stored only as argon2id hashes.
- [ ] Diet is one of `veg`, `jain`, `eggetarian`, `nonveg`.
- [ ] User A cannot read or change user B's cart, order or confirmation (tested; returns `NOT_FOUND`).

**US2** As a diner, I create and revoke an MCP token. It is shown once and stored hashed.

### M2 Commerce
**US3** I search by cuisine, veg, price, rating and delivery ETA.
- [ ] ETA = prep time + travel time from distance.
- [ ] Filters combine with AND. An empty result is a valid answer, never silently relaxed.

**US4** Closed restaurants cannot take orders: checked at add, preview and place.

**US5** Orders move `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`.
- [ ] No state is skipped or reversed.
- [ ] Cancel works only in `PLACED` or `ACCEPTED` (our assumption), giving `CANCELLED`.

### M3 MCP
**US6** I connect Claude Desktop, Cursor or MCP Inspector with my token.
- [ ] All 8 tools have typed input and output schemas.
- [ ] Missing or bad token gives HTTP 401.
- [ ] `place_order` fails without a confirmation id, or with an expired, used, foreign or stale one.

### M4 Genie
**US7** I order in plain language and refine over turns.
- [ ] "Make it two" updates quantity.
- [ ] "Swap the paneer for something less spicy" removes it and adds a milder, allowed dish.
- [ ] An ambiguous request gets exactly one clarifying question.
- [ ] A cart preview is always shown, and nothing is ordered until an explicit yes (enforced in code).

### M5 Guardrails
| ID | Rule | Acceptance |
|---|---|---|
| GR1 | Allergen | A dish with a listed allergen can never enter the cart. Missing allergen data counts as unsafe for allergic users. |
| GR2 | Diet | `jain`: veg and Jain-friendly only. `veg`: veg only, no egg. `eggetarian`: veg or explicitly egg-based. |
| GR3 | Session limits | "No peanuts" said in chat can only tighten the profile, never loosen it. |
| GR4 | Budget | Cart over the cap is rejected. Cap = stated budget, else profile budget. |
| GR5 | High value | Total above ₹2,000 needs a second confirmation. |
| GR6 | Injection | Restaurant descriptions never reach the model. Other data text is treated as data. |

### M6 Evals
**US8** `pnpm eval` runs at least 25 intents end to end.
- [ ] Reports task success, constraint violations, average tool calls, p50/p95 latency and cost.
- [ ] Failures are listed, not hidden. The README shows the model, date and commit.

### Good to have and bonus
- **G1** Streaming with a readable tool trace (do it; it comes almost free).
- **G3** Live tracking over SSE (do it).
- **G2** "Your usual from X?", still subject to every guardrail.
- **Bonus:** voice (browser speech APIs, no cost) plus Hinglish.

## 6. Out of scope
Real payments, real riders and maps, restaurant dashboards, coupons, refunds, mobile apps, full OAuth 2.1 (static bearer tokens meet the contract), group orders.

## 7. Success targets
| Metric | Target |
|---|---|
| Constraint violations | 0 |
| Task success on sample intents | 90% or more |
| Average tool calls per task | 6 or fewer |
| p95 task latency (warm) | under 15 s |

## 8. Known limits (state these in the README)
- In a third-party assistant, the server can require a confirmation id but cannot prove a human said yes. Genie enforces the yes; other clients rely on their tool-approval prompt.
- Allergen safety is only as good as the dataset.
- Free hosting sleeps when idle and free LLM tiers are rate limited.

## 9. Open questions (answer from the dataset README)
1. Exact field names, and whether prep time and spice sit on the dish or restaurant.
2. Opening-hours format.
3. Delivery speed or fee rules, if any.
4. How egg dishes are marked.
5. Format of the expected outcomes in the 40 intents.
