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
| Exact product lookup and cited answers | `src/knowledge.ts`, `src/product-evidence.ts` |
| Baseline evaluation | `tests/engine.test.ts`, `tests/fixtures/` |

The test suite uses real Ed25519 assertions and an in-memory broker with mocked provider results. The fictional Alder Distribution price list covers near-identical SKUs, conflicting prices and missing availability. PDF, DOCX and XLSX fixtures exercise the actual parsers. Use the dashboard's `tests/knowledge-contract.test.mjs` and `supabase/tests/tech_desk_broker.sql` to check the published schemas and broker permissions. Live-model accuracy requires a separately authorised evaluation.

## Running the service

Set `HUB_ISSUER`, `HUB_KEYS_JSON` (a JSON map of key IDs to Ed25519 public PEMs), `HUB_BROKER_ORIGIN` (the Hub HTTPS origin) and `HUB_BROKER_ADMISSION_TOKEN` on the engine. Set the matching `AXION_KNOWLEDGE_*` values server-side in the dashboard. Run `npm start` behind a TLS ingress. The listener binds to loopback and uses port `8080` by default. The health route is `GET /healthz` and the contract route is `POST /v1/knowledge`.

Each request uses a short-lived Ed25519 assertion over the exact JSON body and routing fields. Responses use TLS and the schema binds them to the request. For a network retry, use a fresh assertion and nonce with the same request ID and exact body. The Hub validates current permissions before returning a cached response.

The engine processes a single version per renewable lease. It reads at most 20 MiB and uses bounded extraction workers. It accepts text PDFs, DOCX, XLSX, CSV, Markdown and UTF-8 text. PDF citations preserve the page. CSV and XLSX evidence carries the sheet and row in the passage text. Scanned documents require OCR and legacy DOC/XLS require conversion. Plain-text extraction has no layout or image recognition.

The Hub performs exact-token and vector retrieval over current, permitted versions and publishes each version atomically. A SHA-256 check detects duplicate versions of the same document. An archive revokes retrieval access. Approved expert answers come first. The engine checks exact model identifiers, looks up supported structured prices with decimal precision, preserves cited excerpts and returns the v1 answer states the broker can persist. Provider calls, model configuration and usage accounting stay behind the broker. The Phase 4 broker provides an OpenAI adapter with independent embedding and interactive settings.

## Deployment and dashboard follow-up

Use an HTTPS host for the Node listener that supports the 180-second processing deadline, worker threads and packaged PDF fonts. The Hub currently streams documents in a Vercel Function response and accepts publications up to 4 MB from the engine. Vercel's 4.5 MB function request and response limits block a hosted guarantee for the engine's full 20 MiB input range. The Hub needs a safely scoped transfer mechanism for larger files or an upload limit aligned with the broker. For an authorised pilot, use a disposable workspace, securely provision mirrored service credentials, and verify request signing, document ingest, retrieval and revocation before enabling hosted Tech Desk.

Dashboard changes for the remaining K1 capabilities belong in the Hub repository:

- Extend broker retrieval with keyword ranking and metadata filters alongside vector and exact identifier ranking. Keep current-version, workspace and document access checks before ranking and replay.
- Extend `save-answer` to persist `partially_answered` and `awaiting_expert`, validated missing-information details, and deterministic calculations with citation-linked inputs. The current SQL accepts verified answers, literal excerpts, conflicts and unable-to-verify.
- In the expert workflow, deduplicate open reviews under the same workspace, domain and category, support a reviewed category suggestion, and add approved answer invalidation and safely ranked paraphrase matching. Retain the expert identity, provenance and review dates.
- Add provider adapters behind the existing scoped broker for Anthropic, Gemini, Azure OpenAI and approved self-hosted endpoints. Add model-aware embedding compatibility before mixing provider embeddings.
- Add scheduled job recovery when the workflow requires background execution. The current broker recovers expired leases through status checks and the dashboard exposes a retry action.

K2 should prioritise an adjudicated retrieval and citation benchmark, keyword and metadata retrieval, and citation-linked calculations and partial answers. Run a fictional hosted pilot before opening access to customer documents.
