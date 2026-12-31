# 🔁 RECURSA: Free-Model Project Builder & Code Reviewer

> Build your project one feature at a time with a coding partner that explains its proposed changes, or paste code for a focused review. Uses local Ollama by default, or a hosted OpenRouter model explicitly marked `:free`. No paid model route is supported by the code assistant.

![tests](https://img.shields.io/badge/tests-102%20passing-brightgreen) ![cost](https://img.shields.io/badge/cost-%240-blue) ![deps](https://img.shields.io/badge/runtime%20deps-0-blue) ![deploy](https://img.shields.io/badge/deploy-Vercel%20Hobby-black) ![license](https://img.shields.io/badge/license-MIT-lightgrey)

## Run the frontend (one command)

```bash
npm install
ollama pull qwen2.5-coder:7b  # install Ollama first if needed; one-time model download
npm run dev            # opens http://127.0.0.1:3000 for build/review
npm run dev:offline    # offline research demo; code requests need a configured model
```

- Your browser opens automatically. If it doesn't, open the **URL printed in the terminal**. Press `Ctrl+C` to stop.
- **Port busy?** It automatically uses the next free port (or choose one: `npm run dev -- --port 4000`).
- **Safe by default:** it only listens on `127.0.0.1` (your own computer), not on your network.
- **Config (optional):** copy `.env.example` to `.env.local` and edit it. It is loaded automatically; real environment variables win.
- **Editing the frontend** (`public/`)? Just refresh the page. **Editing the backend?** use `npm run dev:watch` for auto-restart.
- Needs Node 20+ (`node -v`). No account, key or database needed.

| Command | What it does |
|---|---|
| `npm run dev` / `dev:offline` / `dev:watch` | Local server: `public/` UI + `/api/*`, same handlers and headers as Vercel (live / offline demo / auto-restart) |
| `npm test` | 100 offline tests (unit, integrity/fuzz, repetition, load, deploy-readiness, frontend E2E) |
| `npm run backtest` | Replays labeled cases as of historical dates, compares ranking formulas, gates regressions |
| `npm run load -- --requests 300 --concurrency 30` | HTTP load test (or `--url https://your-app.vercel.app`) |
| `npm run snapshot -- "question"` | Records live results with per-provider success, duplicate, and failure diagnostics so you can label them and backtest on **real** data |
| `npm run research -- "question"` | Interactive terminal mode |

## Build, debug, test, explain, and review in the browser

- **Build:** describe a feature, optionally paste relevant project files, and get file-by-file code, setup steps, and focused tests.
- **Debug:** describe the expected and actual behavior, optionally include an error or relevant code, and get an evidence-based diagnosis and verification steps.
- **Tests:** describe the behavior to cover, optionally include implementation or existing tests, and get focused tests that follow the project's conventions.
- **Explain:** paste code to get a grounded explanation of its flow and edge cases; optionally specify what to focus on.
- **Review:** paste code for prioritized, actionable correctness, reliability, and security findings.
- No multi-step interview or project upload. You choose what context to share; responses never claim to edit files or run tests.
- **Free model setup:** local Ollama is the default (`qwen2.5-coder:7b`). For a hosted free model, configure OpenRouter and select a model ID ending in `:free`. The server rejects other model IDs and uses a fixed OpenRouter URL.
- Project code sent to Ollama stays local. A hosted provider receives submitted code; remove secrets and private data first.
- The previous cited research engine remains available through its API and CLI, but the main UI is now for building and reviewing projects.

## The scoring formula (asked, validated, shown)

`score = w₁·relevance + w₂·authority + w₃·freshness + w₄·agreement + w₅·uniqueness`

| Profile | relevance | authority | freshness | agreement | uniqueness |
|---|---|---|---|---|---|
| **balanced** (default) | 0.35 | 0.25 | 0.20 | 0.15 | 0.05 |
| relevance_first | 0.60 | 0.15 | 0.10 | 0.10 | 0.05 |
| authority_first | 0.25 | 0.50 | 0.10 | 0.10 | 0.05 |
| recency_first | 0.30 | 0.15 | 0.45 | 0.05 | 0.05 |

Validation: all five weights present, each a finite number in [0,1], total within 1 ± 0.01 (then normalised), no unknown keys. Every signal is in [0,1], so scores are always in [0,1]. This is property-tested over 200 random formulas. Future-dated sources get a neutral freshness score (they can't game it).

## Validations and verifications

**Input validation (backend):** 20 KB body cap (streamed), JSON-object check, goal ≤ 300 chars, control characters stripped, enum checks, client-supplied drafts **re-sanitised** (forged `confirmed`/limits/weights are dropped and re-asked), `exclude` ≤ 100 URLs, server-side caps on depth/time/searches, optional `ACCESS_KEY`, per-client rate limit (429 + `Retry-After`).

**Source validation:** only `http(s)` URLs, bounded title/snippet length, markdown-injection characters neutralised in titles, duplicate URLs merged, near-identical texts collapsed.

**Report verification (`verifyReport`, run on every report, shown in the UI):** contract compliance · citations resolve to listed sources · unique sources · safe URLs · scores in [0,1] · weights valid · ranking sorted · budget respected · length respected · recency respected · every bullet traces to its cited source · no near-duplicates · no repeated bullets · excluded sources respected (+ warnings: summary cited, has sources). Tests prove it **catches tampering** (fabricated claim, bad citation, duplicate, unsorted, out-of-range score…).

## It does not repeat itself

| Kind of repetition | What prevents it | Test |
|---|---|---|
| Same story on several URLs | Near-duplicate collapse (token Jaccard ≥ 0.8) | `repetition.test.ts` |
| Same bullet/sentence twice in a report | Summary and Key findings never overlap; repeated-bullet check | ✓ |
| Same canned answer for different questions | Different questions → different top source, <20% source overlap, no cross-topic leakage | ✓ |
| Same sources every time you re-ask | **"Find different sources"** / `exclude`: never repeats until the pool is exhausted, then says so | ✓ (API + UI) |
| Same question, same inputs | Deterministic by design: identical output for identical inputs. Results change only when the underlying sources change | ✓ |

## Backtesting

`npm run backtest` has two layers. **Ranking layer:** each formula over each case's full candidate set. **End-to-end layer:** the whole agent. Cases are replayed **as of their own date** (time-travel, with a test that no doc is dated after its as-of date). Metrics: nDCG@3, P@3, R@5, MRR, fact coverage, verification. A saved baseline gates regressions (−0.02 nDCG tolerance).

Current results on the bundled cases (nDCG@3, end-to-end): balanced **0.69**, relevance_first 0.67, authority_first 0.86, recency_first 0.57 *(run `npm run backtest` for the exact table)*.

> **Read this honestly.** The 5 bundled cases are *hand-built* to exercise trade-offs (stale vs fresh, keyword-spam, old-but-foundational, duplicates). They validate the ranking logic and catch regressions. They are **not evidence of real-world accuracy**, and because I labeled them, they favor authority. The tool prints a warning and **refuses to recommend new weights below 20 labeled cases**. What it *did* find: the default "balanced" formula is weak against keyword-stuffed pages (spam case nDCG@3 ≈ 0.40 vs ≈ 0.86 for authority_first). If your domain is spam-prone, choose `authority_first` in the interview.
>
> **Backtest on real data:** `npm run snapshot -- "your question"` saves live results to `backtest/fixtures/`; set each doc's `rel` (0–3); labeled snapshots join the backtest automatically.

## Load and integrity testing

| Test | Result on the reference run* |
|---|---|
| 300 concurrent in-process runs | 100% OK, all verified, answers identical under concurrency, p95 ≈ 0.5 s |
| 200 HTTP requests @ concurrency 25 (real server) | 0 failures, p95 ≈ 0.4 s |
| `npm run load` 300 req @ 30 | 100% 200s, ~390 req/s |
| 400 sequential runs | heap growth ≈ 15 MB (no leak) |
| 40 runs, half with a dead provider | only the failing runs degrade (breakers are per-run) |
| Hung provider | run still finishes inside its time budget |
| 150 fuzzed contracts × hostile data (`javascript:` URLs, `<script>`, huge snippets, bad dates) | all verified & compliant; inputs never mutated; no markdown/HTML injection |
| Oversized / malformed / forged bodies | clean 400/413, never a 500 |
| Rate limit | 429 after the limit, other clients unaffected |

\*Measured against the **offline** corpus, so this tests the engine, HTTP layer and concurrency, **not** live Wikipedia/HN/arXiv latency. Use `npm run load -- --url <your deployment>` for that (be polite to the free APIs).

## Deploy to Vercel (frontend + backend, free)

```bash
npm i -g vercel && vercel login
vercel          # preview
vercel --prod
```

- **Frontend:** static files in `public/` (no inline scripts/styles, so the strict CSP works).
- **Backend:** `api/code.ts`, `api/clarify.ts`, `api/research.ts`, `api/health.ts`: thin Web-standard handlers over `src/handlers.ts`.
- **Config:** `vercel.json` (functions with `maxDuration` 30/10/5 s, security headers, `no-store` on the API).
- **Env vars (all optional):** `ACCESS_KEY` (recommended for public deployments), `RATE_LIMIT_PER_MIN`, `CODE_LLM_PROVIDER`, `CODE_OLLAMA_MODEL`, `CODE_OPENROUTER_MODEL` (must end in `:free`), and `OPENROUTER_API_KEY`. Research supports Ollama or free-tagged OpenRouter models. See `.env.example`.
- After deploying: `curl https://<app>/api/health`, open the site, run one question, then `npm run load -- --url https://<app> --requests 20 --concurrency 3`.
- A deploy-readiness test statically checks: every function configured, only `src/handlers` imported, **nothing reachable from `api/` uses `fs`/`readline`/CLI**, CSP has no `unsafe-inline`, no secrets in `.env.example`, zero runtime dependencies.

> Not verified here: I could not deploy to a real Vercel account or load the UI in real browsers from this environment. The frontend is tested end-to-end in jsdom against the real server; the first deploy is the final check. The rate limiter is per serverless instance (best effort).

## Free stack

Search: Wikipedia, Hacker News (Algolia), arXiv (no keys; arXiv adapter self-throttles to ~1 request / 3 s). Code assistant: local Ollama by default, or a free-tagged OpenRouter model; paid model IDs are rejected. Research LLM: optional, Ollama or free-tagged OpenRouter. State: none. Hosting: Vercel Hobby (personal use; check current terms). Tests: Node's built-in runner, `tsx`, `jsdom` (dev only).

## Research engine

```
CLARIFY (incl. formula) → PLAN → SEARCH (parallel, deadline-bounded) → EVALUATE → gaps? → RECURSE (new pattern)
        ↑ re-ask                      │ errors → HEALER (retry · query rewrite · circuit breaker)
                                      ↓
              CONFLICTS → DIVERSIFY → SYNTHESIZE → VERIFY → report + verification + healing log
```

The research engine remains available separately from the build/review UI. Its clarification API still supports customized research contracts.

## Structure

```
src/        contract · clarifier · agent · search · evaluator · healer · synthesizer · verify
            handlers · http · ratelimit · server (dev) · llm · mock · config · cli
api/        clarify.ts research.ts health.ts          (Vercel functions)
public/     index.html style.css app.js md.js         (frontend, CSP-clean)
backtest/   dataset · engine · run · snapshot · baseline.json · fixtures/
scripts/    load.ts
tests/      clarifier healer search evaluator agent handlers formula repetition integrity load deploy frontend backtest
```

## Limitations

- Extractive mode (no LLM) quotes top sentences; it can't paraphrase or detect conflicts. An LLM adds that.
- Snippets are analysed, not full pages. Wikipedia/HN/arXiv give breadth, not the whole web.
- Relevance is token overlap, so it can be fooled by keyword-stuffed text; authority/agreement weights mitigate this (see the backtest note).
- Citations show provenance, not truth. Verify important results.

## License

MIT
