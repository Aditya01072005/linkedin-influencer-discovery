# EDXSO LinkedIn School Influencer Discovery Tool

**Repository** `linkedin-influencer-discovery`

**Author and Maintainer** Aditya Chauhan

The tool finds LinkedIn posts for a search phrase, groups commenters across posts and ranks
profiles for EDXSO’s school outreach. Each ranked profile links back to its source posts.
The dashboard defaults to a labelled synthetic dataset. You can also use Apify, supply post
URLs or upload an export. See the [technical note](TECHNICAL_NOTE.md) for the architecture
and the [Author](#author) section for project attribution.

## Live Demo & Video Walkthrough

- **Live Deployment:** [Open the application on Render](https://linkedin-influencer-discovery.onrender.com/)
- **Demo Video:** [Watch the walkthrough on Google Drive](https://drive.google.com/file/d/1EUadpeZvG7AKl8GUAjx-IGAkH8xbg209/view?usp=sharing)

The application is hosted on Render and configured to use **Gemini**. The local
implementation also supports **Ollama with Qwen3:4b**.

> Login credentials are shared separately with authorized reviewers. Render’s free tier
> may experience cold-start delays after periods of inactivity.

```
Phrase Input → Post Discovery → Commenter Extraction → AI Analysis → Ranking → Results (UI + CSV/JSON)
```

## Local evaluation results

The default hybrid ranking placed **10 high-value profiles in the first 10 positions** on
the 30-profile synthetic benchmark. The dataset contains 12 high-value profiles, so those
10 results account for 83.33% of all high-value profiles.

| Configuration | NDCG@10 | Precision@10 | Recall@10 | Spearman correlation |
| --- | ---: | ---: | ---: | ---: |
| Hybrid (50% Ollama, 30% TF-IDF, 20% rules) | 1.000 | 100% | 83.33% | 0.8913 |

- **Runtime** fell from 210.993s to 151.539s across two 15-profile synthetic discovery runs.
  That saves 59.454s per run in this comparison, a **28.2% reduction**.
- **Verification** passed all 39 automated tests and 11 manual functional checks.
- **External API calls** were zero during local synthetic evaluation. The application used
  local Ollama inference and recorded zero Apify actor runs and zero Gemini calls.

These results measure ranking on fictional profiles. Rules alone matched the hybrid’s
top-10 metrics. The benchmark does not establish performance on live data, extraction
coverage or outreach success. Timing depends on hardware and workload. See the
[technical note](TECHNICAL_NOTE.md#4-ranking-and-evaluation) for all configurations from
`outputs/benchmark_report.json`.

### Dashboard and profile review

The redesigned dashboard supports dark mode, sortable profiles, a details drawer and
charts for scores, personas, quality gates and stage timings. Headline evidence determines
the final persona independently of the score. Grounding checks accept supported wording
and remove unsupported claims. Ambiguous roles go to human review. The dashboard also
shows aggregate Ollama token counts, model loading time and inference duration.

## Quick start (local)

Requires Python 3.10+.

```powershell
python -m venv .venv
.\.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env              # macOS/Linux: cp .env.example .env
# configure the providers you plan to use in .env
python scripts/make_test_dataset.py # (re)creates the synthetic test dataset
```

### Web UI
```powershell
uvicorn app.api:app --reload
# open http://127.0.0.1:8000
```

### CLI
```powershell
python cli.py "K12 B2B Sales"                       # auto: Apify if token set, else test dataset
python cli.py "K12 B2B Sales" --mode apify          # post search and comments via Apify
python cli.py "K12 B2B Sales" --mode urls --url <post_url_1> --url <post_url_2> ...
python cli.py "K12 B2B Sales" --mode upload --file my_export.csv
python cli.py "K12 B2B Sales" --mode replay --from-run <run_id> --weights 0.5,0.3,0.2  # rescore a saved snapshot
python cli.py "K12 B2B Sales" --mode test           # labelled synthetic dataset
python scripts/run_benchmark.py                     # 30-profile ranking benchmark & ablation study
```

Every run writes to `outputs/<run_id>/`:

| File | Contents |
|---|---|
| `results.json` | full run: posts, commenters, scores, explanations, methods, warnings, `data_label` |
| `posts.csv` | the 5 posts: URL, author, date, snippet, commenters extracted |
| `commenters_ranked.csv` | ranked people: name, profile URL, role/org/location, indicators, score, explanation, post IDs/URLs |
| `post_commenter_map.csv` | one row per (post, commenter) edge: explicit traceability |
| `raw_snapshot.json` | saved provider posts and comments for replay |
| `audit_manifest.json` | sealed SHA-256 hashes of raw inputs & exports, model/actor versions, stage timings |

## Keys

| Variable | Where to get it | Needed for |
|---|---|---|
| `APIFY_TOKEN` | https://console.apify.com/settings/integrations | real post search + comments |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey | LLM classification + embeddings |

Gemini is the default AI provider. Without a Gemini key, that mode uses local TF-IDF and rules.

### Local Ollama setup

Run Ollama with Qwen3 4B available on the same host as the application. Use these settings
for local classification with word and character TF-IDF similarity.

```dotenv
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=qwen3:4b
OLLAMA_BATCH_SIZE=5
```

Select **Synthetic dataset** or pass `--mode test` for local input. Ollama mode does not
fall back to Gemini. Screenshot extraction requires Gemini Vision. The `apify` and `urls`
modes still contact Apify, and synthetic input alone does not disable a configured cloud model.

## Data modes

| Mode | Discovery (stage 2) | Comments (stage 3) | Real data? |
|---|---|---|---|
| `apify` | Apify actor `harvestapi~linkedin-post-search`, `sortBy=date` | Apify actor `harvestapi~linkedin-post-comments` | ✅ |
| `urls` | user pastes post URLs | Apify comments actor | ✅ |
| `upload` | user-exported JSON/CSV | from file | ✅ (user-provided) |
| `test` | `data/test_dataset.json` | from file | ❌ **SYNTHETIC**, labelled in UI and exports |

Upload CSV columns: `post_url, commenter_name, commenter_profile_url` (+ optional `commenter_headline,
comment_text, commented_at, post_author, post_author_url, post_date, post_snippet`).
JSON: `{"posts": [Post...], "comments": [Comment...]}` (see schema below).

## Verifying extraction accuracy against a manual check

1. Open each of the 5 discovered post URLs on LinkedIn yourself (normal browsing, no bots or scripts) and note
   every commenter in a CSV using [data/manual_template.csv](data/manual_template.csv). Profile URL is optional;
   matching falls back to the name.
2. Run:
   ```powershell
   python scripts/verify_extraction.py --manual my_manual.csv --run outputs/<run_id>/results.json
   ```
3. You get per-post **recall / precision** and the exact missing or extra people, saved to
   `outputs/<run_id>/verification_report.md`.

The same manual CSV can also be fed through the full AI pipeline with `--mode upload --file my_manual.csv`.
Include `commenter_headline` so the AI has something to rank on.

## Schema (`app/models.py`)

- **Post**: `post_id, url, author_name, author_profile_url, author_headline, posted_at, snippet, comments_count, source`
- **Comment**: `post_id, post_url, commenter_name, commenter_profile_url, commenter_headline, comment_text, commented_at`
- **Commenter** (de-duplicated by canonical profile URL): `name, profile_url, headline, current_role, organisation,
  location, commented_on_post_ids[], commented_on_post_urls[], comments[], persona, indicators[], rule_score,
  embedding_score, llm_score, relevance_score (0–100), rank, explanation`
- **RunResult**: `run_id, phrase, mode, data_source, is_test_data, created_at, posts[], commenters[], total_comments, methods, warnings[]`

## Project layout

```
app/
  config.py            settings from .env
  models.py            data schema
  pipeline.py          6-stage orchestration + de-duplication
  export.py            JSON/CSV exports with traceability
  api.py               FastAPI backend (+ serves frontend/)
  providers/           apify.py · manual.py · test_dataset.py
  analysis/            signals.py (rules) · embeddings.py · llm.py · gemini.py · ollama.py · personas.py · ranker.py · screenshot.py
  trust/               security.py · budget.py · privacy.py · injection.py · grounding.py · consistency.py · quality.py · snapshot.py
  evaluation/          metrics.py · benchmark.py (NDCG, P@K, MAP, Spearman & ablation study)
  verify.py            manual ground-truth extraction verifier
frontend/              responsive dashboard with light and dark themes (index.html, app.js, styles.css)
data/                  test_dataset.json · eval_benchmark.json · manual_template.csv · suppression_list.txt
scripts/               make_test_dataset.py · verify_extraction.py · run_benchmark.py
tests/                 pipeline, provider, classification, persona, authentication and evaluation tests
Dockerfile             non-root production container image
cli.py
```

## Website and API authentication

Set secrets in the deployment environment or a private local `.env`, then restart the server.
Keep credentials out of source control, URLs and logs.

| Configuration | Behaviour |
| --- | --- |
| `APP_USERNAME` and `APP_PASSWORD` | The browser prompts for login. Basic authentication covers the entire site, static assets, documentation, API configuration and downloads. Set both together. A partial configuration stops startup. The username cannot contain a colon. |
| Both Basic settings plus `APP_ACCESS_TOKEN` | API clients can send `X-Access-Token` instead of Basic credentials on `/api/` routes, including downloads. Browser login still protects the website. |
| Only `APP_ACCESS_TOKEN` | Legacy mode protects API routes except `/api/config`. The frontend prompts for a token and keeps it in session storage. The website and documentation remain public. |
| All three unset or blank | Authentication is disabled. Use this only for isolated local development. |

**Require HTTPS before exposing the service.** Basic credentials are encoded, not encrypted.
Use a unique long password and a separate high-entropy API token. Terminate TLS at a trusted
proxy, preserve the external host and scheme, and accept forwarded headers only from that proxy.
Keep the application port private. Query-string tokens are ignored.

State-changing requests with cross-origin browser metadata are rejected. Non-browser API clients
can omit browser origin headers. After `RATE_LIMIT_AUTH_PER_MIN` failed or missing credentials
(default 10 per client IP in a rolling minute), protected requests receive HTTP 429 with
`Retry-After`. Counters are in memory per worker. Configure shared limits at the proxy for
multi-worker deployments.

## Deployment

Cloud hosting requires a Python web service, HTTPS, protected secrets and a writable
output directory. Enable [HTTP Basic authentication](#website-and-api-authentication)
before public access. Use persistent storage for saved runs and suppression records.
The application stores jobs in memory, so use one worker unless job state is shared.

For Ollama, provision enough memory and compute for Qwen3 4B and run Ollama in the
application’s network namespace. The client accepts only loopback addresses. A cloud
service cannot use Ollama on your laptop through `localhost`. The Docker image contains
the web application only. If the host cannot run Ollama locally, select Gemini explicitly
with a server-side key or use TF-IDF and rules without a key.


**Option A — Render / Railway / Fly.io:**
- Build: `pip install -r requirements.txt`
- Start: `uvicorn app.api:app --host 0.0.0.0 --port $PORT`
- Set provider credentials as needed and enable website authentication as described above.

**Option B — Docker**
```powershell
docker build -t linkedin-influencer-discovery .
docker run --rm -p 127.0.0.1:8000:8000 --env-file .env linkedin-influencer-discovery
```

## Tests & CI

```powershell
python -m unittest discover -s tests -v
```
The local [CI workflow](.github/workflows/ci.yml) defines the test suite and a synthetic CLI smoke test.

## Responsible data handling & Trust layer (`app/trust/`)

- **PII minimisation & redaction:** stores only name, public profile URL, headline, PII-redacted comment text,
  and posts commented on. Emails and phone numbers are stripped before storage or sending to Gemini.
- **Opt-out, retention & erasure:** runs older than `RETENTION_DAYS` (default 30) are purged automatically;
  `DELETE /api/privacy/person` removes a person from every saved run, re-seals the audit manifest, and adds
  them to `data/suppression_list.txt`.
- **AI guardrails & quality gates:** third-party text is screened for prompt injection and wrapped in
  `<untrusted_profile>` blocks; LLM claims are grounded against source text; large LLM/embedding disagreements
  are queued for human review; 17 quality gates (`G1`–`G17`) and a SHA-256 `audit_manifest.json` run on every job.
- **Security & cost caps:** API keys sent via headers only (masked in logs), security headers + rate limits +
  optional Basic login and API token authentication, upload magic-byte checks, and per-run Apify/Gemini cost caps.
- Verify all trust controls locally with `python -m unittest discover -s tests -v`.

## Author

**Author and Maintainer** Aditya Chauhan

**Repository** `linkedin-influencer-discovery`
