# Knowledge Engine K2.1 integration

The verified Dashboard revision is [`afde9c6e21d366d3b20b56877437cf35a9657f31`](https://github.com/dallassymons-dot/axion-dashboard-website/tree/afde9c6e21d366d3b20b56877437cf35a9657f31) on `feat/knowledge-broker-d71`. Its protocol implementation is [`12912ee2ab16b36723e4e9007a82d892025d0252`](https://github.com/dallassymons-dot/axion-dashboard-website/commit/12912ee2ab16b36723e4e9007a82d892025d0252). D7.1 has a [ready Dashboard preview](https://axion-d3fc61ox1-dcs-ventures.vercel.app) and is ahead of Dashboard `main` at `99d95f9`. The [D7.1 handover](https://github.com/dallassymons-dot/axion-dashboard-website/blob/afde9c6/docs/knowledge-engine-handover-d71.md) records disabled hosted activation. No hosted data was accessed or changed.

## Engine configuration and behaviour

- Set `HUB_ISSUER`, `HUB_KEYS_JSON`, `HUB_BROKER_ORIGIN` and `HUB_BROKER_ADMISSION_TOKEN` using the matching Hub issuer, key IDs/public PEMs, HTTPS origin and server-side admission secret. The optional `HUB_LISTEN_HOST` and `PORT` default to `127.0.0.1` and `8080`. Verify `GET /healthz` after `npm start` on Node 24. Use a TLS ingress and a runtime with worker threads, PDF assets and the existing 180-second ingestion deadline.
- Enable `HUB_BROKER_D71_ENABLED=true` only with a Dashboard build that accepts the optional admission field. The compatible default omits the field. A D7.1 Hub with its feature flag off grants no new capabilities and the engine uses the v1 path. The engine branches on the capabilities granted for the signed operation and performs at most one retrieval per admitted capability.
- `HUB_BROKER_D71_ANSWER_LIMIT` accepts integers 1–20 and defaults to 16. Standalone retrieval honours the signed limit. Broker metadata remains internal and the public envelope stays `knowledge.v1`. The Dash-board's filters are validated in its broker and SQL. Public v1 requests expose no category or historical-date filters.
- For follow-ups, the engine asks the broker for up to four authorised user questions and re-retrieves current evidence. It can reuse an explicitly named product for quantities, compatibility or VAT questions, and an explicit pair for comparisons. Ambiguous requests for a larger or regional model ask for context through the saved missing-information state. Source quotes preserve their original language.
- D7.1 validates labelled rows and independently recomputes persisted decimals. Claims retain literal evidence, qualifiers and the full citation tuple. The existing Dashboard details view reads and renders claims, calculations and missing fields. Under D7.1, prose and calculations outside the SQL verifier's vocabulary retain the compatible literal-evidence path or receive an explicit missing-input detail. An expert request must exist before `awaiting_expert` can be saved. The context response does not supply an authorised issue ID, and ordinary answers do not create reviews automatically.
- The approved-answer lookup still uses the broker. D7.1 rechecks invalidation, expiry, workspace, domain and source access before reuse or replay. The workflow exercises explicit expert invalidation of a documentless approval and rejects its cached response. Existing broker checks also protect archived and superseded version references.

## Verification

```sh
npm run typecheck
npm test
npm audit
AXION_D71=true bash tests/integration/run.sh /path/to/dashboard afde9c6
AXION_REPLAY_OUT=/tmp/axion-k2.jsonl AXION_GENERALISATION_OUT=/tmp/axion-norwick.jsonl \
  AXION_REPLAY_ONLY=true bash tests/integration/run.sh /path/to/dashboard afde9c6
AXION_REPLAY=/tmp/axion-k2.jsonl AXION_REPLAY_LIMIT=16 npm run eval
AXION_REPLAY=/tmp/axion-norwick.jsonl AXION_REPLAY_LIMIT=16 npm run eval -- --generalisation
```

The harness archives the Dashboard revision, runs its migrations and contract tests, and uses local GoTrue, PostgREST and PostgreSQL with the actual Dashboard HTTP broker. Storage bytes and provider responses are mocked. It verifies scoped ingestion and replacement, v1 compatibility, detailed calculation and partial-answer persistence, context, cross-workspace and same-workspace conversation boundaries, revoked cache entries, and archive. The SQL replay executes the actual hybrid retrieval function using fixture vectors and no model calls. See [results and limits](../eval/results/k21/README.md).

## Dashboard and hosting dependencies

- Hosted activation requires the D5 through D7.1 migration chain, the Dashboard flag `AXION_KNOWLEDGE_BROKER_D71_ENABLED=true`, an authorised HTTPS engine host, matching server credentials and a disposable workspace. Provider calls require their own authorisation and budget. K2.1 verified production-mode engine startup and health locally. No Engine deployment or live-model run was authorised or verified.
- D7.1 still streams through the existing payload-limited broker and uses single-request atomic completion. D7.2 must provide the private leased-download service and staged atomic publication described in the [K2 handover](dashboard-handover-k2.md). The existing engine descriptor path verifies a 20 MiB fixture at its configured HTTPS destination, but that test does not establish hosted support or real gateway revocation.
- The D7.1 SQL retrieval order put some required sources between positions 11 and 16. Raising the answer limit beyond 16 does not improve Recall@10 in this replay. Improvement at that cutoff belongs in the broker ranking, with a larger independently scored conflict and product corpus before using it as a release gate.
