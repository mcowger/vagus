# Agent Guidelines & Session Protocols

Guidance for AI agents and contributors working in this repository. See `docs/planning/` for requirements, technical design, and milestone specifications.

## Stack

- **Bun 1.4.4** runtime, **TypeScript** end-to-end, **Bun workspaces** monorepo (`apps/server` + `apps/web`). Formatting is handled by `bun fmt` (configured in `bunfig.toml`); there is no Node.js, Biome, ESLint, or Prettier toolchain.
- Server: **Hono** on `Bun.serve`, **tRPC**, **BetterAuth**, **Kysely** + `bun:sqlite`, **plainjob**.
- Frontend: **React 19**, **tRPC + TanStack Query**, **Tailwind CSS v4** via `bun-plugin-tailwind`.

## Start the Dev Server

**Agents and background use: use the managed dev-server scripts.** They detach the server into its own session with `setsid`, track it via `.dev-server.pid`, and log to `.dev-server.log` — no `nohup`/`disown`, no blocked shells, and clean process group termination on stop. **Never start the server with raw `... &`/`nohup` from an agent shell.**

```bash
bun run dev:agent         # start detached (polls /healthz, fails fast on error)
bun run dev:foreground    # start in foreground for debugging (agents should not use)
bun run dev:status        # check running status and assigned port
bun run dev:stop          # stop server process group and clean up pidfile
```

### Server Execution & Port Selection

- The server binds to a branch-stable port allocated by `scripts/port-allocator.ts` (or `$PASEO_PORT` / `$PORT` env override).
- Pidfile lives at `.dev-server.pid` and logs at `.dev-server.log` (gitignored).

## Authentication (Google OAuth + API Keys)

Humans sign in **only** via **Google OAuth**; robots/automation authenticate with **API keys**. There is **no email/password login**. Account creation is gated by a domain whitelist plus an admin allowlist. See `docs/planning/AUTH_GOOGLE_ONLY.md` for the full design.

### Env vars

| Var                                         | Purpose                                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth creds. If either is unset, the Google provider is **not mounted** and `/api/auth/sign-in/social` 404s.  |
| `BETTER_AUTH_URL`                           | Public base URL (e.g. `https://host`). Required in prod for OAuth callbacks and secure cookies.                      |
| `ADMIN_EMAILS`                              | Comma-separated admin allowlist (case-insensitive). These emails become `admin` and **bypass** the domain whitelist. |
| `SIGNUP_ALLOWED_DOMAINS`                    | Comma-separated domains allowed to create an account. Empty = any domain.                                            |
| `DEV_AUTH_ENABLED`                          | Dev/test only (ignored when `NODE_ENV=production`). Enables `POST /dev/login` and the seed script.                   |

### Agent login in dev (no real Google needed)

Real Google OAuth can't be driven headless. With **`DEV_AUTH_ENABLED=true`** (and `NODE_ENV` != `production`) the server mounts a dev-only login that **simulates a Google sign-in** — it enforces the same `ADMIN_EMAILS` / `SIGNUP_ALLOWED_DOMAINS` rules, so it can't create any account Google couldn't.

```bash
# Start with dev auth on (also preseeds an admin user + API key on detached start)
DEV_AUTH_ENABLED=true ADMIN_EMAILS=you@example.com bun run dev:agent

# UI/session login: mint a session cookie for an allowed email
curl -c cookies.txt -X POST "http://localhost:$(bun run port)/dev/login" \
  -H 'content-type: application/json' -d '{"email":"you@example.com"}'
# → { ok: true, userId, role }. Reuse cookies.txt for authenticated requests.
# A disallowed email returns 403 (same as real login would reject it).
```

- The managed **detached** start (`dev:agent`) runs `scripts/seed-dev.ts` when `DEV_AUTH_ENABLED=true`: it ensures the first `ADMIN_EMAILS` user exists and writes a raw API key to gitignored **`.dev-api-key`**. (Foreground start does not seed — run `bun scripts/seed-dev.ts` manually if needed.)
- **Robot/API access**: send the key from `.dev-api-key` in the **`x-api-key`** header; it resolves to the owning admin user.
- Admins can also mint/revoke keys from **Admin Settings** (API Keys panel) or the `apiKeys` tRPC router (admin-only).

## Live Styling (Tailwind CSS)

- **No manual CSS build step is required.**
- `bun-plugin-tailwind` is configured in `bunfig.toml`:
  ```toml
  [serve.static]
  plugins = ["bun-plugin-tailwind"]
  ```
- `apps/web/index.html` references `<link rel="stylesheet" href="./src/index.css" />`. Bun automatically compiles Tailwind CSS utility classes dynamically when serving static assets.

## UI & Design Conventions

- **Canvas & Palette**: High-readability clean slate light design (`bg-slate-50`, `bg-white`, `text-slate-900`) with high contrast typography and semantic color-coded cards.
- **Top Header Banner**: Dark slate-to-indigo gradient banner (`bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-xl`) featuring semi-transparent pill badges (`bg-indigo-500/30 text-indigo-200`) and timestamp chips (`bg-white/10`).
- **Semantic Card Color Accents**:
  - **Executive Summary**: Indigo gradient header (`from-indigo-50/50 to-white`), `Sparkles` icon (`text-indigo-600`), `border-indigo-100`.
  - **Why It Matters**: Warm Amber card header (`bg-amber-50/50`), `Lightbulb` icon (`text-amber-600`), `border-amber-100`, `text-amber-900`.
  - **Key Takeaways**: Fresh Emerald card header (`bg-emerald-50/50`), `ListChecks` icon (`text-emerald-600`), `border-emerald-100`, `text-emerald-900`, with circular numbered step pills (`bg-emerald-100 text-emerald-700`).
  - **Story Clusters**: Slate cards with cluster badge tags (`bg-indigo-100 text-indigo-800`) and collapsible deep dives.
- **Interactive Favicon Citations (`CitationPill`)**:
  - Never display raw internal article IDs (e.g., `art_123`) in reader UI.
  - Render source citations as interactive badges (`CitationPill`) containing:
    - Publisher domain favicon via `https://www.google.com/s2/favicons?domain=<hostname>&sz=32`
    - Clean domain name (e.g., `techcrunch.com`)
    - External hyperlink opening in a new tab (`target="_blank" rel="noopener noreferrer"`)
    - Full article title on hover.
  - Parse citation tags smoothly in continuous text blocks via `TextWithCitations`.
- **Task Model Matrix UI**:
  - Model assignment uses a unified 1-row-per-task mapping table (`TaskModels.tsx`) connecting task capabilities (Extraction, Embedding, Synthesis, Scoring, Formatting) to assigned providers and models.
  - Model dropdowns pull live dynamically from `/v1/models` and filter choices by required task modality (`text` vs `embedding`).

## Pipeline & Backend Conventions

- **DB-Driven Settings**: Provider credentials, API endpoints, system parameters, and model routing choices are strictly database-backed (`provider_config`, `system_setting`, `task_model`).
- **Pipeline Stage Cascade (`coordinator.ts`)**:
  - Pipeline execution auto-cascades through all 8 stages (`fetch` → `dedup` → `embed` → `cluster` → `score` → `synthesize` → `format` → `notify`).
  - Stage execution queries all active users from the `user` table and auto-provisions default user profiles when missing.
- **Story Clustering (`clustering/index.ts`)**:
  - Near-duplicates group at `clustering_similarity_threshold`; groups then merge when centroids are close or share 2+ dominant title names. Merges below the threshold need a yes from the `event_identity_merge` **decision model** (TypeSafe Jev via `@typesafe-ai/sdk`, `llm/decision.ts`, probability ≥ 0.8).
  - `event_identity_merge` must be assigned a Jev model (e.g. `jev-1.14` on Plexus); its provider `baseUrl` may end in `/v1`.
- **Broad Curator Mode & Dynamic Embeddings**:
  - Leaving user interest criteria empty defaults scoring to **Broad Curator Mode** (baseline score `0.50`), ensuring items qualify for downstream synthesis.
  - Profile vectors automatically re-embed using `getEmbedder(db)` whenever vector dimension mismatches (e.g., 128d mock vs 1536d OpenAI) are detected.

## Root Scripts (`package.json`)

| Command                  | What it does                                                  |
| ------------------------ | ------------------------------------------------------------- |
| `bun run dev:agent`      | Managed detached dev server (preferred for background agents) |
| `bun run dev:foreground` | Run server interactively in foreground                        |
| `bun run dev:status`     | Check dev server running state and port                       |
| `bun run dev:stop`       | Gracefully stop dev server process group                      |
| `bun run port`           | Print branch-allocated port for current worktree              |
| `bun run typecheck`      | Typecheck server and web apps                                 |
| `bun run format`         | Format the repository with `bun fmt`                          |
| `bun run format:check`   | Verify formatting without writing (`bun fmt --check`)         |
| `bun run test`           | Run test suite via `bun test`                                 |

## Live Tests Protocol

- **Explicit Approval Required**: Executing live integration tests (e.g. `bun run test:live` or commands with `RUN_LIVE_TESTS=1`) is strictly prohibited without explicit user approval each and every time.

## Subagent Parallel Execution

- **Batch Subagent Dispatch**: When executing independent parallel tracks using subagents, ALL `task` tool calls MUST be invoked concurrently in the **same message turn**.
- **Do Not Serialise Spawns**: Calling `task` for one subagent in Turn N, waiting for its result, and calling `task` for another subagent in Turn N+1 executes tasks sequentially rather than in parallel. Always issue all `task` invocations in a single response turn when parallel execution is required.

## Verification & agent-browser

- **Run checks before finishing**: Always run `bun fmt --check`, `bun test`, and `bun run typecheck` after making changes.
- **Visual Verification**: Use the `agent-browser` tool/CLI to verify UI features and end-to-end user flows in the browser.
- **Inspect Images**: Use the `read` tool to inspect generated screenshots (`.png`) and confirm page layout and styling.
