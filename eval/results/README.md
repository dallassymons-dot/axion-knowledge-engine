# K2 evaluation results

The dataset contains 163 distinct questions, with 97 development and 66 held-out cases. [Commit 6306cf8](https://github.com/dallassymons-dot/axion-knowledge-engine/commit/6306cf8) freezes the fictional corpus, expected answer conditions, passage/version labels, missing information and forbidden claims. The held-out cases were scored on the final retrieval and reasoning configuration. They share the fictional product register with development cases, so this is a question holdout and does not establish generalisation to unseen product lines.

K1 and K2 below use the same fixed scoped broker fixture and final scoring code. The K1 reports were regenerated against the original engine to correct punctuation handling in the scorer and add reranking and arithmetic metrics. No gold labels changed. The fixture uses the same lexical candidate ordering for both engines and one independent mock quote proposal. It approximates the v1 candidate limit and permission boundary. Its Recall@10 scores the eight candidates actually available.

| Metric | Sample | K1 | K2 | Assessment |
| --- | ---: | ---: | ---: | --- |
| Factual conditions and answer state | 163 | 54.60% | 79.14% | +24.54 pp, simulated pipeline |
| Factual conditions and state, held-out | 66 | 53.03% | 71.21% | +18.18 pp, simulated pipeline |
| Retrieval Recall@10 | 152 | 82.24% | 82.24% | Below 95%. Broker shortlist fixed |
| Reranked MRR | 152 | 0.6578 | 0.8191 | +0.1613 over the same shortlist |
| Exact product coverage across eligible questions | 153 | 98.69% | 83.01% | Below 100%. Abstentions count as uncovered |
| Critical factual or gold evidence error | 147 | 41.50% | 0.68% | One K2 case used a valid alternative passage absent from the gold labels. It contained the correct inlet value |
| Invalid citation tuples | 162 K1 / 133 K2 citations | 0 | 0 | Zero observed |
| Gold citation coverage | 159 required references | 57.23% | 79.87% | +22.64 pp |
| Answer coverage | 163 | 98.77% | 78.53% | −20.24 pp |
| Abstention recall | 10 | 20.00% | 100% | Meets the sample target |
| Abstention precision | 2 K1 / 35 K2 abstentions | 100% | 28.57% | K2 also abstained on 25 answerable questions |
| Conflict recall | 2 | 0% | 50% | Below 95%. One question lacked both conflicting passages in the shortlist |
| Conflict precision | 0 K1 / 1 K2 conflict predictions | — | 100% | One prediction. Insufficient evidence for a production accuracy claim |
| Deterministic arithmetic with scoped candidates | 3 | — | 100% | All three internal results correct. V1 stores literal evidence |
| Scoped fixture leakage | 163 | 0 | 0 | Zero observed |
| Simulated provider calls | 163 | 320 | 167 | −153 |
| Approximate simulated provider input tokens | 163 | 26,374 | 2,808 | Character count divided by four. Actual billing unmeasured |

The strict critical metric flags a forbidden claim or an answer without a gold citation on cases marked critical. The only K2 flag was AX421's inlet, where an alternative catalogue row supplied the same 36 mm value. There were zero forbidden critical claims in the sample. A correct product token alone does not establish factual accuracy. K1 often quoted the correct product's wrong specification. Exact product coverage requires the right product identity in the cited answer and counts answers omitted after filtering as uncovered.

[All K1 results](k1-all.json) · [All K2 results](k2-all.json) · [Held-out K1](k1-held.json) · [Held-out K2](k2-held.json). The JSON reports also include local p95 processing time. Mock timings exclude network and model latency.

The separate dashboard integration suite tests real PostgreSQL and GoTrue access controls, version activation, replacement, archive, conversation ownership and expert permissions. The fixture intercepts external provider calls and simulates the Storage response body. Standards such as a 95% live-model factual accuracy target and hosted performance remain unmeasured.
