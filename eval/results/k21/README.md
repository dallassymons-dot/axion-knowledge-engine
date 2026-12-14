# K2.1 evaluation

The original 163 K2 questions and gold labels remain frozen. The 66 previously held-out questions are now the K2.1 regression subset. The separate [Norwick register](../../generalisation.ts) froze 46 unfamiliar questions before implementation. SQL replay uses actual Dashboard D7.1 retrieval over fictional rows and fixture vectors. Reasoning runs the actual engine with mocked provider proposals and persistence. The separate local HTTP workflow verifies real persistence.

| Metric | K2 | K2.1 | K2.1 target |
| --- | ---: | ---: | --- |
| Regression accuracy, 66 cases | 71.21% | 98.48% | ≥85%, met |
| Full accuracy, 163 cases | 79.14% | 98.16% | Reported |
| Coverage on answerable cases, 153 | 83.66% | 100% | ≥85%, met |
| Recall@10, 152 retrieval cases | 82.24% | 94.74% | ≥95%, missed |
| Reranked MRR, 152 | 0.8191 | 0.9934 | Reported |
| Exact product coverage, 153 | 83.01% | 100% | ≥95%, met |
| Correct product among accepted, 128 / 153 answers | 99.22% | 100% | 100%, met |
| Abstention precision, 35 / 10 abstentions | 28.57% | 100% | ≥75%, met |
| Abstention recall, 10 | 100% | 100% | ≥95%, met |
| Contradiction precision, 1 / 2 predictions | 100% | 100% | ≥95% in this sample |
| Contradiction recall, 2 | 50% | 100% | ≥95% in this sample |
| Gold citation coverage, 159 required references | 79.87% | 97.48% | ≥90%, met |
| Invalid citation tuples, 133 / 161 returned | 0 | 0 | Met |
| Forbidden critical claims, 147 critical cases | 0 | 0 | Met |
| Cross-workspace leakage, 163 cases | 0 | 0 | Met |

The critical gold-evidence scorer flagged the correctly valued AX421 alternative catalogue source on both engines. This is separate from a forbidden claim. K2.1 still missed the gold conditions on that case, one partial-answer label, and one procedure. Full reports retain the failures. The new deterministic suite contains 20 genuine contradictions, 20 non-contradiction controls and 26 calculation cases, including rejected inputs. It supplements the two frozen conflict questions.

## Retrieval-only sweep

These runs keep K2 reasoning and change only the shortlist. D7.1 computes a single stable ranking and applies its limit last. The 8-candidate SQL run independently matched the top-20 prefix on 163/163 queries. The other limits use prefixes of the actual SQL ranking.

| Candidates | Recall@10 | Reranked MRR | Factual and state accuracy | Both conflict sources answered |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 91.12% | 0.9145 | 87.73% | 1/2 |
| 12 | 94.74% | 0.9934 | 94.48% | 1/2 |
| 16 | 94.74% | 0.9934 | 96.32% | 2/2 |
| 20 | 94.74% | 0.9934 | 96.32% | 2/2 |

The engine defaults to 16 because it matches 20 on this accuracy and conflict sample. Enabling structured results then raises the full mock score to 98.16%. Estimated mock input tokens fall from 26,374 to 1,842, and simulated provider calls fall from 320 to 160. These are fixture estimates rather than live billing or network latency measurements.

## Norwick generalisation

The final replay scored 46/46 factual/state conditions, 43/43 product identity and gold citations, 43/43 mean Recall@10, 3/3 appropriate abstentions and 1/1 deterministic calculation. There were zero invalid citation tuples, forbidden claims or leakage. The first run exposed a scorer bug that split slash-bearing product IDs at the first slash and an engine mismatch with the documented `compatible accessory` field label. Both were corrected without altering any gold labels. Norwick contains no positive contradiction benchmark case. Its fictional product register and mocked provider limit conclusions about real-company accuracy.

No authorised live model was run. Spend was CHF 0. A hosted pilot, broader independent evidence and a broker ranking improvement are still needed before using these results to gate proactive learning.
