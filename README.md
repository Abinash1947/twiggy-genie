# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat agent. The diet, allergen,
confirmation and spend rules are enforced in server code, so no model or prompt can skip them.

**Live:** https://twiggy-genie-0s8l.onrender.com  &nbsp; **MCP endpoint:** `https://twiggy-genie-0s8l.onrender.com/mcp`

## Run it

Needs Node 22.

```bash
npm ci
cp .env.example .env      # optional: add GEMINI_API_KEY for the model-driven agent
npm run build
npm start                 # http://localhost:3000
```

The first start creates the tables and loads 120 restaurants and 3,000 dishes. For development run
`npm run dev` and `npm run web` in two terminals.

## Test logins

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.test` | `twiggy-demo-123` | Vegetarian, peanut allergy, Bengaluru, ₹500 |
| `mumbai@twiggy.test` | `twiggy-demo-123` | Non-vegetarian, Mumbai, ₹700 |

The login page has a button for each.

## Get an MCP test token

```bash
curl -X POST https://twiggy-genie-0s8l.onrender.com/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tg_eval_..."}
```

Signed-in users can also create a token on the Profile page.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-0s8l.onrender.com/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

**Cursor** (`~/.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-0s8l.onrender.com/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)

```json
{ "mcpServers": { "twiggy": { "command": "npx",
  "args": ["mcp-remote", "https://twiggy-genie-0s8l.onrender.com/mcp", "--header", "Authorization: Bearer TOKEN"] } } }
```

### Tools

| Tool | Notes |
|---|---|
| `search_restaurants` | Filters: dish or name, cuisine, veg, price, rating, delivery ETA, spice, category, extra allergens. Only returns dishes safe for the user. |
| `get_menu` | Full menu, each dish marked `orderable` with a `blocked_reason`. |
| `add_to_cart` | `mode: "set"` changes quantity, `0` removes. One restaurant per cart. |
| `view_cart` | |
| `preview_order` | Returns a single-use `confirmation_id` (10 minutes). Above ₹2,000 it needs `acknowledge_high_value: true` on a second call. |
| `place_order` | Requires the `confirmation_id`. |
| `track_order`, `cancel_order` | `order_id` optional (latest). Cancel works until the kitchen starts preparing. |

## Feature status

| Requirement | Status |
|---|---|
| M1 sign up, log in, profile, per-user isolation | Done |
| M2 search, filters, ETA, lifecycle simulator, closed restaurants | Done |
| M3 MCP server, typed input and output schemas, bearer auth | Done. Checked with the SDK client and MCP Inspector |
| M4 Genie: multi-turn edits, one clarifying question, preview then "yes" | Done |
| M5 allergen, diet, ₹2,000 and injection guardrails in code | Done |
| M6 eval script | Done. Partial Gemini run: see below |
| G1 streaming and tool trace | Done |
| G2 "your usual" from past orders | Done |
| G3 live tracking pushed into chat (SSE) | Done |
| Bonus: voice in and out | Done (browser speech APIs, so support varies by browser) |
| Bonus: Hinglish | Done for common phrases; broader with a model |
| Bonus: group order by link | Done |
| Bonus: time of day and weather suggestions | Done (Open-Meteo, no key) |

## Evals

```bash
npm run eval                  # 40 sample intents, offline rules planner
npm run eval -- --heldout     # 12 new phrasings
npm run eval -- --llm         # configured model (--limit=25 --pause=8000 for free tiers)
```

Each intent gets a fresh user and an in-memory database, and goes through the real agent and MCP
tools. After the first reply the script answers "yes" and checks that exactly the previewed order
was placed. Results are written to `evals/results-*.json`.

| Run | Passed | Constraint violations | Avg tool calls | Avg latency | p95 | Model cost |
|---|---|---|---|---|---|---|
| Sample intents, rules | 40/40 | 0 | 5.35 | 33 ms | 71 ms | $0 |
| Held-out, rules | 12/12 | 0 | 4.92 | 36 ms | 80 ms | $0 |
| gemini-3.5-flash-lite, sample intents 1-19 (stopped early) | 13/19 | 0 | not recorded | not recorded | not recorded | not recorded |

How to read these numbers:

- In the Gemini run, 3 of the 19 cases hit the free-tier rate limit (429) and were handled by the rules planner; all 3 passed. Gemini itself passed 10 of 16. Most failures were asking a question instead of refusing or offering an alternative.
- The rules planner was written while looking at the sample intents, so 40/40 is a regression check, not a measure of how well it understands language.
- The held-out set scored **10/12 with 1 allergen violation** on its first run. The phrasings were fixed afterwards, so it is no longer unseen.
- Latency is for the offline planner with an embedded database. A model and a hosted database will be much slower.
- 11 of the 40 sample requests cannot be met from this dataset (Delhi has no chicken biryani, for example). Offering a safe alternative or declining passes only when a plain SQL query agrees that nothing fits.

### One failure, and the fix

*"I can't eat wheat. Something for lunch please"* added Pav Bhaji, which contains gluten. The parser
only knew "no X", "without X", "allergic to X" and "X-free". It now reads each clause for any
"can't have" cue together with an allergen word, and errs towards excluding. A test pins the
phrasings. Allergies saved in the **profile** were never affected: the cart checks those directly.

## Tests

`npm test` covers the MCP flow over HTTP, token and user isolation, confirmation reuse, expiry,
cart changes and concurrent placement, every diet and allergen block, all 8 injected descriptions,
the confirmation gate, and the model loop against a scripted server that tries to order by itself.
Set `DATABASE_URL` to run the same suite on real Postgres.

## Deploy (Render + Neon, both have free tiers)

1. Create a Postgres database on Neon and copy its connection string.
2. On Render, New → Blueprint, pick this repo. Set `DATABASE_URL` and `GEMINI_API_KEY`.
3. Open `/healthz`. `agent` should show the model name, not `rules`.

If you create a Web Service by hand instead, use build command `npm ci --include=dev && npm run build` and start command `npm start`.

A free Render service sleeps after 15 idle minutes and takes about a minute to wake. An uptime
monitor that calls `/healthz` every 10 minutes keeps it awake. A `Dockerfile` is included for other hosts.

## Assumptions and limits

- Delivery is free: the dataset has no fees. "Under ₹X" means the order total.
- `is_open: false` is always enforced. `open_hours` is enforced only with `ENFORCE_OPEN_HOURS=true`, so tests run at any hour.
- Addresses are not geocoded. ETA uses the city centre.
- Allergen and Jain labels are taken from the dataset as given.
- Over plain MCP the server cannot see the human. It forces preview, then place (and a second preview step above ₹2,000). Genie also requires the user's own "yes".
- In a group order, a friend's dish follows the friend's diet and allergies. The host is warned at preview if it contains their allergen.
- Rate limits are in memory, so they are per server instance.

## AI usage log

| Tool | Used for | Checked by |
|---|---|---|
| Claude (Anthropic) | Wrote the initial code, tests, eval script, UI and docs from the problem statement and dataset; helped debug the deployment | Automated tests, evals, browser screenshots, MCP Inspector |
| Done by me, with Claude guiding | Set up the Gemini key, GitHub, Neon and Render; ran the Gemini eval | Ordering tested on the live site |
| Model inside the app (Gemini by default) | Picks dishes and writes replies at run time | Code guardrails |
