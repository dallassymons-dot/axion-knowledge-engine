# K4 verification

The Briar benchmark freezes expected results in engine commit `8776a3f`. The 113 English and German cases use fictional provider records and a bounded in-memory read port. The [machine-readable report](business.json) scores source selection separately from evidence outcomes.

| Measure | Result | K4 target |
| --- | ---: | ---: |
| Source selection | 54/54 | ≥95% |
| Evidence outcomes | 59/59 | Individual criteria below |
| Inventory | 13/13 | Zero critical calculation errors |
| Pricing | 13/13 | Zero critical calculation errors |
| CRM | 6/6 | 100% accepted record identity |
| Email | 5/5 | Statements remain attributed to correspondence |
| Documents and approved knowledge | 7/7 | Historical and approved sources retain their labels |
| Permissions and evidence integrity | 9/9 | Zero disclosure or cross-workspace leakage |
| Unavailable integration handling | 6/6 | ≥95% |
| Accepted record identity | 12/12 | 100% |
| Business record references | 12/12 | 100% |
| Integration failures classified correctly by K3 | 9/9 | Zero as confirmed gaps |

The fixture run recorded zero forbidden evidence acceptances. Ten additional cross-source test scenarios covered exact totals, partial outages, stale and revoked evidence, variant mismatches, tax and unit limits, and refusal of an external write. The engine's business read port only accepts bounded read requests. Scoped cache policy and revocation were exercised against fixtures. Live grant and revocation enforcement and business-reference persistence remain unverified until the Hub implements the proposed operations. [Dashboard handover](../../../docs/dashboard-handover-k4.md)

## Local Dashboard integration

The local HTTP harness used Dashboard revision [`7bc5165d94faec9c575cc248d00c4e4d17caf091`](https://github.com/dallassymons-dot/axion-dashboard-website/tree/7bc5165) for the broker, transfer handler and database migrations. It exercised real PostgreSQL, GoTrue, PostgREST and the broker's signed request path. Storage bytes and AI responses were mocked. The engine read and verified a 20 MiB workbook over the private HTTPS transfer, staged two chunks and published 237 passages. The workflow checked atomic replacement, staging cleanup, archive denial and single-request completion for small documents. Separate engine tests exercise lost acknowledgements, transfer descriptor validation and bounded failure handling.

| Provider | Engine path | Dashboard capability | Verification |
| --- | --- | --- | --- |
| NetSuite | ERP identity, distinct stock fields and selling prices | Planned | Fictional records only |
| HubSpot | CRM identity, account and contact fields | Planned | Fictional records only |
| Outlook | Authorised correspondence evidence | Planned | Fictional records only |
| Gmail | Authorised correspondence evidence | Planned | Fictional records only |
| SharePoint | Shared D6/D7/D7.2 document pipeline | Document connector and broker | Local broker and connector contracts with fixtures |
| OneDrive | Shared D6/D7/D7.2 document pipeline | Document connector and broker | Local broker and connector contracts with fixtures |
| Google Drive | Shared D6/D7/D7.2 document pipeline | Document connector and broker | Local broker and connector contracts with fixtures |
| Manual upload | Private versioned ingestion | Legacy and D7.2 document broker | Local broker and transfer path with mocked Storage |

Live third-party reads and hosted K4 execution remain unverified. The local workflow made no paid API requests. It did not change Dashboard or hosted Supabase.

The run passed 119 engine tests, 15 Dashboard contract tests and seven Dashboard SQL suites. Type checking and the dependency audit passed. Production-mode startup returned HTTP 200 on `/healthz` and HTTP 404 on `/business/preview`.

## K2.1 and K3

| Regression | Result |
| --- | --- |
| K2.1 frozen benchmark | 160/163 factual and state outcomes (98.16%), 153/153 answerable coverage, Recall@10 of 144/152 (94.74%) |
| K2.1 held-out | 65/66 factual and state outcomes (98.48%) |
| K2.1 Norwick | 46/46 factual and state outcomes |
| K3 Rosenwerk | All 133 cases matched their expected outcomes |

The K2.1 replay used captured D7.1 SQL shortlists with simulated persistence and AI calls. Scores matched the K2.1 baseline. The full run returned no invalid citations or cross-workspace leakage and added no forbidden critical claims. The K3 replay remains deterministic and preview-only. [K2.1 full](k21-regression-all.json) · [Held-out](k21-regression-held.json) · [Norwick](k21-regression-norwick.json) · [K3](k3-regression.json)

The same-host full replay recorded 157 simulated provider calls for K4 and 160 for the K3 baseline. Local p95 was 5.02 ms and 5.83 ms respectively. These are timings for the replay harness with mocked persistence and provider responses.
