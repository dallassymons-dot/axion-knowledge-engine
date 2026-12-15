# Axion Knowledge Engine

Standalone Node.js 24 service for Axion Tech Desk. K1 uses the Hub broker and the `knowledge.v1` schemas from [dashboard Phase 4](https://github.com/dallassymons-dot/axion-dashboard-website/tree/f162853). The engine holds a broker admission credential and the Hub's public verification keys. Supabase, user access, provider credentials and expert approval stay with the Hub.

```sh
npm ci
npm run typecheck
npm test
```

| Component | Entry point |
| --- | --- |
| HTTP service and signed requests | `src/main.ts`, `src/server.ts`, `src/security.ts` |
| Scoped Hub callbacks | `src/broker.ts` |
| Ingestion, file extraction and publication | `src/ingestion.ts`, `src/extraction.ts`, `src/extract-worker.ts`, `src/spreadsheets.ts` |
| Query intent, evidence reranking and cited answers | `src/query.ts`, `src/product-evidence.ts`, `src/reasoning.ts`, `src/decimal.ts`, `src/knowledge.ts` |
| Evaluation and integration | `eval/`, `tests/*.test.ts`, `tests/integration/run.sh` |

The test suite uses real Ed25519 assertions and an in-memory broker with mocked provider results. The fictional Alder Distribution price list covers near-identical SKUs, conflicting prices and missing availability. PDF, DOCX and XLSX fixtures exercise the actual parsers. Use the dashboard's `tests/knowledge-contract.test.mjs` and `supabase/tests/tech_desk_broker.sql` to check the published schemas and broker permissions. Live-model accuracy requires a separately authorised evaluation.

## Running the service

Set `HUB_ISSUER`, `HUB_KEYS_JSON` (a JSON map of key IDs to Ed25519 public PEMs), `HUB_BROKER_ORIGIN` (the Hub HTTPS origin) and `HUB_BROKER_ADMISSION_TOKEN` on the engine. Set the matching `AXION_KNOWLEDGE_*` values server-side in the dashboard. Run `npm start` behind a TLS ingress. The listener binds to loopback by default. Set `HUB_LISTEN_HOST=0.0.0.0` for a managed private ingress when needed. `PORT` defaults to `8080`. The health route is `GET /healthz` and the contract route is `POST /v1/knowledge`.

Each request uses a short-lived Ed25519 assertion over the exact JSON body and routing fields. Responses use TLS and the schema binds them to the request. For a network retry, use a fresh assertion and nonce with the same request ID and exact body. The Hub validates current permissions before returning a cached response.

The engine processes a single version per renewable lease. It reads at most 20 MiB and uses bounded extraction workers. It accepts text PDFs, DOCX, XLSX, CSV, Markdown and UTF-8 text. PDF citations preserve the page. CSV and XLSX evidence carries the sheet and row in the passage text. Scanned documents require OCR and legacy DOC/XLS require conversion. Plain-text extraction has no layout or image recognition.

The Hub performs exact-token and vector retrieval over current, permitted versions and publishes each version atomically. K2 reranks the Hub's eight answer candidates using structured fact coverage and lexical relevance. English and German query patterns retain exact product identifiers, including hyphens and leading zeros. Known units, currencies, qualifiers and source locators remain tied to each fact. The internal evaluator computes supported totals, differences, directed percentage change and unit conversions. The v1 broker stores verified trusted answers or authorised literal evidence, so generated calculations and missing-information details are kept internal. Unsupported follow-ups abstain because the current broker exposes no prior authorised turns.

## Evaluation

```sh
npm run eval -- --development
npm run eval -- --held-out
npm run eval
bash tests/integration/run.sh /path/to/axion-dashboard-website 8a77192
```

The 163-question fictional corpus and gold labels were committed before K2 optimisation. [Evaluation results](eval/results/README.md) explains the scoring, limitations and acceptance status. The integration command needs Docker and Node 24. It archives the selected dashboard revision into a temporary directory, applies the dashboard's SQL locally and runs the real HTTP broker with GoTrue and PostgreSQL. Storage response bytes and OpenAI outputs are fixtures. Local ports 3200, 3201 and 49912–49914 must be available.

Live evaluation stays disabled by default. `npm run eval:live -- --enable-live /private/manifest.json` uses one to ten short-lived, Hub-signed requests for the fictional benchmark, with an approved engine HTTPS origin, a declared model and a token limit that the Hub must enforce. [Live manifest fields](eval/live.ts) lists the required inputs. The dashboard must supply the exact signed request JSON and mapped current citation IDs. The runner cannot observe provider token or cost data through v1. Keep the manifest and credentials out of Git.

## Deployment

Use an HTTPS host that supports the 180-second ingest deadline, worker threads and packaged PDF fonts. The existing broker's response and publication limits require deployment work to cover the full input range. When a compatible private transfer gateway is available, set `HUB_DOCUMENT_TRANSFER_ORIGIN` to its distinct fixed HTTPS origin. The default document path works with the existing broker. The descriptor flow is covered by engine transport tests and requires a Hub and gateway pilot before rollout.

See [Dashboard handover — Knowledge Engine K2](docs/dashboard-handover-k2.md) for the exact changes needed to ship larger documents, full-corpus hybrid retrieval, authorised follow-ups and richer persisted answers.

## K2.1

The engine negotiates D7.1 hybrid retrieval, labelled claim persistence and authorised conversation context while keeping the public `knowledge.v1` envelope. Set both service flags only on a compatible Hub. The default candidate limit is 16. See the [integration and rollout notes](docs/k21-integration.md) and [K2.1 benchmark results](eval/results/k21/README.md).

## K3 learning preview

Run the deterministic [Rosenwerk evaluation](eval/k3-cases.ts) with `npm run eval:k3`. To inspect a read-only proposal:

```sh
npm run learning:preview -- --dry-run eval/fixtures/k3-preview.json
```

Use an authorised local snapshot shaped by [the closed schema](src/learning/model.ts). Keep exported observations and source references private. A bounded search remains provisional. Only provide `coverage: "complete"` after authorised inventory inspection of the specific fact. `missingAttribute` can focus a persisted partial answer on its actual gap. Preview exposes opaque references and scope conditions so a reviewer can trace proposals to their authorised originals.

The K3 command has no HTTP route, persistence, assignment or delivery capability. [Results](eval/results/k3/README.md) and the [Dashboard handover](docs/dashboard-handover-k3.md) cover the D7.1 integration evidence and pending broker work.

## K4 business intelligence and D7.2

K4 protects current-business questions on the existing answer route. Where live evidence is unavailable, D7.1 details can show the gap and preserve independently supported document facts. The provider-neutral business pipeline is available for controlled offline evaluation:

```sh
npm run business:preview -- --dry-run eval/fixtures/k4-preview.json
npm run eval:k4
```

The preview accepts a bounded local snapshot and never contacts external providers. ERP, CRM and email reads need the proposed [Dashboard business broker capabilities](docs/dashboard-handover-k4.md). The grant and evidence schemas keep workspace, record, field, connection, freshness and source references separate. Business record references stay outside public document citations.

To enable D7.2 on a compatible Hub, set `HUB_BROKER_D72_ENABLED=true` and `HUB_DOCUMENT_TRANSFER_ORIGIN` to the distinct approved HTTPS origin. Keep D7.1 enabled when required for hybrid answers. Ingestion negotiates a scoped download and stages publication when the legacy payload ceiling is exceeded. Publication only becomes visible after the Hub verifies and activates the complete manifest. Keep D7.2 disabled by default until the Dashboard migrations, gateway, credentials and hosted pilot are verified. [Dashboard D7.2 protocol](https://github.com/dallassymons-dot/axion-dashboard-website/blob/7bc5165/docs/knowledge-engine-handover-d72.md)

```sh
AXION_D71=true AXION_D72=true bash tests/integration/run.sh /path/to/dashboard 7bc5165
```

This local workflow needs Docker, Node 24, Python 3 and OpenSSL. It uses the actual Dashboard HTTP routes and transfer handler, disposable local database/auth, a temporary trusted TLS certificate and mocked AI/Storage bytes. [K4 results and integration limits](eval/results/k4/README.md)

## K5 multimodal processing

Searchable PDFs use embedded text. When a native table has unique, aligned product rows and explicit headers, ingestion preserves model-to-cell relationships and recognised conditions. Unclear layouts retain extracted text. The offline preview handles local scanned PDF pages, PNG/JPEG labels and diagram text, supplied transcripts, scoped catalogue comparisons and fictional research records. OCR and visual output remain observations. Preview assets stay outside document publications. The signed `knowledge.v1` answer contract is unchanged.

```sh
# Install Tesseract 5 and the English and German language data on the processing host.
# Debian packages: tesseract-ocr tesseract-ocr-eng tesseract-ocr-deu.
npm ci
AXION_TEST_OCR=true npm test
npm run eval:k5
npm run multimodal:preview -- --dry-run eval/fixtures/k5/preview.json
```

Use `AXION_OCR_TESSDATA` if the language data is outside Tesseract's default directory. Set `AXION_OCR_LANGUAGE` to `eng`, `deu` or `eng+deu` for the local preview. A photo, diagram or PDF preview takes an extra local asset path, with a SHA-256 and byte count matching its manifest. The Altrun fixture generator uses Python 3, Pillow, ReportLab and DejaVu Sans Mono. Model provider and browser flows require the [Dashboard handover](docs/dashboard-handover-k5.md). See [K5 results and runtime limits](eval/results/k5/README.md).
