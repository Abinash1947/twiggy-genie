# Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app]
    E[Claude Desktop, Cursor, Inspector]
    F[Friend with a group link]
  end
  subgraph Server[One Node service]
    API[REST API and SSE]
    MCP["/mcp Streamable HTTP, bearer"]
    G[Genie host: confirmation gate, limits]
    P[Planner: model or offline rules]
    T[8 MCP tools]
    S[Commerce services: catalog, cart, orders]
    X[Sanitizer and safety rules]
  end
  DB[(Postgres)]
  LLM[Gemini / Groq / OpenRouter]
  W --> API
  F --> API
  E --> MCP --> T
  API --> G --> P
  G -- MCP client, in memory --> T
  P <--> LLM
  T --> S --> X
  API --> S
  S --> DB
```

One process serves the API, the MCP endpoint and the built web app. Genie is an MCP client of the
same tool server outside assistants use, linked in memory, so there is one set of rules.

## Data model

```mermaid
erDiagram
  users ||--o{ tokens : has
  users ||--o| carts : has
  users ||--o{ cart_items : holds
  users ||--o{ confirmations : gets
  users ||--o{ orders : places
  users ||--o| conversations : chats
  confirmations ||--o| orders : consumed_by
  orders ||--|{ order_items : contains
  restaurants ||--|{ dishes : serves
  dishes ||--o{ cart_items : in
```

`order_items` copies name and price, so history does not change when a menu does.

## Why the confirmation id lives in code

A prompt is a request; a database row is a rule. `preview_order` stores an id bound to the user and
a hash of the cart, prices, address, diet and allergens. `place_order` locks that row and fails if
it is unknown, someone else's, used, expired, or if the hash no longer matches. Two simultaneous
calls produce one order.

The model in Genie is not even given `place_order`. The host calls it, only when the previous turn
showed a preview and the user's whole message is a yes. "Yes but make it two" is an edit. Any other
message drops the pending confirmation.

## Ask or act

- **Ask**, in code, when a reference has nothing to point to ("make it two" with an empty cart).
- **Ask once** when there is no dish, cuisine, meal, diet, price, time or spice signal ("something nice"). The answer is read together with the first message; no second question.
- **Act** otherwise, show alternatives, and let the preview be the safety net: a wrong guess costs one message, not money.
- **Offer, don't add** when what was asked for is unsafe or missing.

With a model, the same policy is in the system prompt, and the dangling-reference case stays in code.

## Guardrails

| Risk | Where it is stopped |
|---|---|
| Allergen or diet conflict | `addToCart` refuses; `preview` and `place` check the whole cart again; search never returns such dishes |
| Allergy mentioned only in chat | Parsed by code and added to every search and add call. Best effort, unlike profile allergies |
| Spend above ₹2,000 | No confirmation id without a second, explicit step |
| Stated limit ("under ₹300") | Applied to search, and the host refuses additions above it |
| Injected restaurant text | Removed before any response or prompt. No tool can change an address or skip confirmation, so a missed injection still cannot act |
| Cross-user access | No tool takes a user id; every query filters by the token's user |

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Own tool loop, no agent framework | Every step is visible and provider-neutral | Streaming and tool-call parsing are ours to maintain |
| Offline rules planner as fallback | The demo survives rate limits; evals are reproducible | Two planners; rules understand far less |
| Stateless MCP | Works on any host, nothing to lose on restart | No server-initiated messages or elicitation |
| Order status derived from time | No timers or workers | Not a real event source |
| Postgres, or PGlite locally | Same SQL everywhere, zero setup | PGlite is single-process |
| Sanitizer is pattern based | Simple and testable | A cleverly worded injection could pass, which is why actions are gated separately |

## With more time

Geocoded addresses, payments, email verification, shared rate limiting, menu availability, a larger
unseen eval set run against several models, and MCP elicitation so outside clients can show a real
yes/no to the person.
