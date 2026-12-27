# Database and MCP contracts
REST payloads are in `openapi.yaml`.

## 0. Dataset mapping
The dataset README is authoritative. Restaurant and dish seed fields are:

- Restaurant: `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`,
  `open_hours`, `is_open`, `price_band`.
- Dish: `id`, `restaurant_id`, `name`, `veg_type`, `jain_friendly`, `spice_level`,
  `allergens`, `price`, `prep_minutes`, `rating`.

Map `cuisine` to `cuisines = [cuisine]`, `open_hours` to `opens_at` and `closes_at`,
`is_open` to `is_active`, `veg_type` to `is_veg` and `has_egg`
(`egg` means `has_egg=true`; `veg` and `nonveg` mean `has_egg=false`), `jain_friendly` to `is_jain`,
`price` to `price_inr`, and `prep_minutes` to `prep_min`. Preserve dataset spice levels
as integers from 0 through 5; no 0-3 remapping is required.

Money is integer rupees. Times are `timestamptz`; opening hours are read in `Asia/Kolkata`.

## 1. Tables

```sql
CREATE TYPE diet AS ENUM ('veg','jain','eggetarian','nonveg');
CREATE TYPE order_status AS ENUM
  ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED');

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text UNIQUE,                 -- null for eval users
  password_hash text,
  is_eval       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
  user_id    uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  name       text,
  address    text,
  city       text NOT NULL,
  lat        double precision,
  lng        double precision,
  diet       diet NOT NULL,
  allergens  text[] NOT NULL DEFAULT '{}',   -- normalised
  budget_inr integer NOT NULL CHECK (budget_inr > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('session','mcp','genie')),
  token_hash text NOT NULL UNIQUE,           -- sha256
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE restaurants (
  id          text PRIMARY KEY,              -- dataset id
  name        text NOT NULL,
  city        text NOT NULL,
  area        text,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  cuisines    text[] NOT NULL,
  rating      double precision,
  description text,                          -- untrusted, never sent to an LLM
  opens_at    time,
  closes_at   time,                          -- may be past midnight
  is_active   boolean NOT NULL DEFAULT true
);

CREATE TABLE dishes (
  id              text PRIMARY KEY,
  restaurant_id   text NOT NULL REFERENCES restaurants,
  name            text NOT NULL,
  cuisine         text,
  price_inr       integer NOT NULL CHECK (price_inr >= 0),
  is_veg          boolean NOT NULL,
  is_jain         boolean NOT NULL DEFAULT false,
  has_egg         boolean,                   -- null = unknown
  spice_level     smallint CHECK (spice_level BETWEEN 0 AND 5),
  allergens       text[],                    -- null = unknown, '{}' = none
  prep_min        integer NOT NULL,
  rating          double precision,
  is_available    boolean NOT NULL DEFAULT true
);

CREATE TABLE carts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL UNIQUE REFERENCES users ON DELETE CASCADE,
  restaurant_id   text REFERENCES restaurants,
  version         integer NOT NULL DEFAULT 1, -- bump on every change
  budget_cap_inr  integer,                    -- stated this order
  extra_allergens text[] NOT NULL DEFAULT '{}',
  stricter_diet   diet,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cart_items (
  cart_id  uuid NOT NULL REFERENCES carts ON DELETE CASCADE,
  dish_id  text NOT NULL REFERENCES dishes,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (cart_id, dish_id)
);

CREATE TABLE confirmations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  cart_id      uuid NOT NULL REFERENCES carts ON DELETE CASCADE,
  cart_version integer NOT NULL,
  total_inr    integer NOT NULL,
  snapshot     jsonb NOT NULL,
  expires_at   timestamptz NOT NULL,          -- now + 10 min
  consumed_at  timestamptz
);

CREATE TABLE orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  restaurant_id   text NOT NULL REFERENCES restaurants,
  confirmation_id uuid NOT NULL UNIQUE REFERENCES confirmations,
  status          order_status NOT NULL DEFAULT 'PLACED',
  total_inr       integer NOT NULL,
  eta_at          timestamptz NOT NULL,
  schedule        jsonb NOT NULL,             -- due time per status
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_items (
  order_id       uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
  dish_id        text NOT NULL REFERENCES dishes,
  name           text NOT NULL,
  unit_price_inr integer NOT NULL,
  quantity       integer NOT NULL,
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE order_events (
  id       bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
  status   order_status NOT NULL,
  at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, status)
);

CREATE TABLE chats (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                 uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  pending_confirmation_id uuid REFERENCES confirmations ON DELETE SET NULL,
  clarification_asked     boolean NOT NULL DEFAULT false,
  created_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id         bigserial PRIMARY KEY,
  chat_id    uuid NOT NULL REFERENCES chats ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user','assistant','tool')),
  content    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE eval_usage (
  chat_id     uuid PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
  usage       jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON restaurants (city);
CREATE INDEX ON dishes (restaurant_id, price_inr);
CREATE INDEX ON orders (user_id, created_at DESC);
CREATE INDEX ON messages (chat_id, id);
```

## 2. MCP tools
`POST /mcp` requires an `Authorization: Bearer <token>` header containing an active MCP token. Missing, invalid, revoked, or expired tokens receive HTTP 401; each request is bound to the token owner's user ID.

Common types:
```ts
type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
type Limits = {                 // can only tighten the profile
  diet?: Diet;
  exclude_allergens?: string[];
};
type CartView = {
  cart_id: string; version: number;
  restaurant: { id: string; name: string; is_open: boolean } | null;
  items: { dish_id: string; name: string; quantity: number;
           unit_price_inr: number; line_total_inr: number;
           spice_level: number | null; allergens: string[] }[];
  total_inr: number; budget_cap_inr: number; eta_min: number | null;
};
```
Stated limits are saved on the cart, so preview and place re-check them. Clearing the cart clears them.

| Tool | Input | Output |
|---|---|---|
| `search_restaurants` | `Limits & { query?, cuisine?, veg_only?, max_price_inr?, min_rating?, max_eta_min?, spice_min?, spice_max?, open_now?=true, limit?=5 }` | `{ results: [{ restaurant_id, name, rating, is_open, eta_min, matching_dishes: [{dish_id, name, price_inr, spice_level, eta_min}] }], hidden_by_guardrails: number }` |
| `get_menu` | `Limits & { restaurant_id, max_price_inr?, spice_max? }` | `{ restaurant_id, name, is_open, dishes: [{dish_id, name, price_inr, is_veg, is_jain, spice_level, allergens, prep_min, rating}], hidden_by_guardrails }` |
| `add_to_cart` | `Limits & { dish_id, quantity (0..50), mode?: "add"\|"set" = "add", max_total_inr?, replace_cart?: boolean }` | `CartView` |
| `view_cart` | `{}` | `CartView` |
| `preview_order` | `{ confirm_high_value?: boolean }` | `{ status: "ready", confirmation_id, expires_at, cart: CartView }` or `{ status: "needs_high_value_confirmation", total_inr }` |
| `place_order` | `{ confirmation_id }` | `{ order_id, status: "PLACED", total_inr, eta_at }` |
| `track_order` | `{ order_id? }` (default latest) | `{ order_id, status, eta_at, timeline: [{status, at}] }` |
| `cancel_order` | `{ order_id }` | `{ order_id, status: "CANCELLED" }` |

- `mode: "set"` handles "make it two"; `set` with `quantity: 0` removes a dish. This covers edits without extra tools.
- Tool descriptions must say: call `preview_order`, show it to the user, and wait for approval before `place_order`.
- Set `readOnlyHint` on reads and `destructiveHint` on `place_order` and `cancel_order`.
- Descriptions of restaurants are never returned.

## 3. Errors
Tool errors return `isError: true` with `{ code, message, details? }`.

| Code | HTTP |
|---|---|
| `UNAUTHORIZED` | 401 |
| `NOT_FOUND` (also for other users' objects) | 404 |
| `VALIDATION_ERROR` | 422 |
| `ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `BUDGET_EXCEEDED` | 422 |
| `RESTAURANT_CLOSED`, `DISH_UNAVAILABLE`, `CART_EMPTY` | 409 |
| `RESTAURANT_CONFLICT` | 409 |
| `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CART_CHANGED` | 409 |
| `CANNOT_CANCEL` | 409 |
| `RATE_LIMITED` | 429 |

## 4. Placing an order (one transaction)
1. `UPDATE confirmations SET consumed_at = now() WHERE id=$1 AND user_id=$2 AND consumed_at IS NULL AND expires_at > now() RETURNING *`
2. Lock the cart; check `version = cart_version`.
3. Re-run all guardrails with current profile and data; recompute the total.
4. Insert order, items and first event; empty the cart.

Any failure rolls back.
