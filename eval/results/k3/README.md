# K3 evaluation and activation status

The fictional Rosenwerk expectations were frozen in [commit 2017b72](https://github.com/dallassymons-dot/axion-knowledge-engine/commit/2017b72). Run `npm run eval:k3` for exact decisions. The fixture suite contains 133 cases. It is deterministic and calls no provider or broker.

| Metric | Result | Scope and initial target |
| --- | ---: | --- |
| Knowledge-gap classification | 22/22 | ≥95% met in fixtures. Three provider or infrastructure failures remained diagnostic |
| Equivalent-request recall | 20/20 | ≥95% met in fixtures |
| Deduplication precision | 20/20 recommended matches | ≥95% met. All 20 non-equivalent controls remained distinct |
| Expert recommendation | 22/22 | Correct recommendation or decline. 10/10 unambiguous assignments met the ≥95% target |
| Structured trusted candidate checks | 24/24 | Includes expired, invalidated, unsupported, unauthorised and conflicting entries. Preview returns candidate references only |
| Proactive detection | 25/25 | One expected finding or a correct no-finding decision per case |
| Engine regression tests | 99/99 | All 92 existing K2.1 tests and seven focused K3 tests passed |

Concurrent preview invocations produced the same duplicate-free proposals without creating a review. This tests deterministic, in-memory aggregation. Durable concurrent uniqueness, actual assignments, structured trusted reuse and grouped notification delivery remain blocked by the Dashboard broker dependencies. The preview cannot create a production request or publish approved knowledge. The unauthorised cases and conflicting/invalidated approval checks exercise candidate rejection in the engine and existing approval enforcement at the broker, separately.

The [D7.1](https://github.com/dallassymons-dot/axion-dashboard-website/tree/afde9c6e21d366d3b20b56877437cf35a9657f31) HTTP workflow used real GoTrue, PostgREST, PostgreSQL and Hub broker endpoints with mocked Storage bytes and AI output. Five Dashboard contract tests and four SQL suites passed. Negotiated D7.1 and legacy admission both passed, including tenant and same-workspace ownership boundaries, expert approval, correction, invalidated-response replay denial, replacement and archive. A persisted D7.1 partial answer then produced a provisional K3 preview alongside the real broker, with no new review row. This demonstrates compatibility with the read-only projection. K3 has no negotiated production learning operations.

## K2.1 regression

Replayed against the same captured D7.1 SQL candidates and mocked provider/persistence used for the K2.1 baseline. Every reported result except local timing matched. No frozen data, gold labels, or answer-pipeline files changed.

| Check | K2.1 | K3 |
| --- | ---: | ---: |
| Factual and state accuracy, full | 98.16% of 163 | 98.16% of 163 |
| Factual and state accuracy, regression subset | 98.48% of 66 | 98.48% of 66 |
| Answerable coverage | 153/153 | 153/153 |
| Recall@10 | 94.74% of 152 | 94.74% of 152 |
| Gold citation coverage | 155/159 | 155/159 |
| Norwick | 46/46 | 46/46 |
| Invalid citation tuples, forbidden critical claims, leakage | 0 observed | 0 observed |

Production-mode startup returned HTTP 200 at the existing health endpoint and HTTP 404 on the learning preview path. No hosted pilot or live model ran. Development API spend was CHF 0.

Proceed with independent K4 development. Production learning remains gated on authorised broker persistence/routing, verified hosted operation, broader independent evaluation, and controlled activation. The remaining retrieval ranking target and D7.2 document transport are separate dependencies.
