# K6 monthly cost model

The model uses public USD list prices checked on **15 December 2026**. Development API and hosting purchases for K6 were **CHF 0**. The figures below are planning estimates. Run `node eval/k6/cost.mjs` to reproduce them. [Inputs and results](../eval/results/k6/cost.json)

Each workspace assumes 20 employees, five questions per employee on each of 20 workdays, 100 four-megabyte documents, 100 ingestions a month, three retained versions, two storage reads per ingest, and 10% scans with two OCR pages each. Each ingestion averages 60 passages, each with 120 embedding tokens. The estimate assumes a 120-token retrieval embedding per question and model fallback on 20% of questions with 3,000 input and 180 output tokens. Actual incidence depends on the customer's source quality and task mix.

| Workspaces | Monthly questions | Monthly ingestions | File storage / uncached egress | Engine nodes budgeted | Axion monthly subtotal | Customer API monthly total |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 20,000 | 1,000 | 12 / 8.2 GB | 1 | $69.00 | $12.43 |
| 50 | 100,000 | 5,000 | 60 / 41 GB | 2 | $93.00 | $62.16 |
| 100 | 200,000 | 10,000 | 120 / 82 GB | 4 | $141.43 | $124.32 |

Axion fixed allowances are one $20 Vercel Pro seat, one $25 Supabase Pro project with included Micro compute after plan credits, and a $24 Lightsail Linux node for each 2-vCPU/4-GB allocation in the table. Node counts are costing scenarios independent of verified hosted sizing. Storage uses 100 GB included, then $0.0213/GB. Uncached transfer uses 250 GB included, then $0.09/GB. The 100-workspace case adds $0.43 file storage overage. Extra database compute, vector database disk, staging, SMTP, backups beyond plan limits, load balancing, GST/VAT, support and commercial payment fees are outside these subtotals. [Vercel](https://vercel.com/pricing) · [Supabase](https://supabase.com/pricing) · [AWS Lightsail](https://aws.amazon.com/lightsail/pricing/)

The customer-owned credentials scenario uses $0.02 per million retrieval and document tokens for `text-embedding-3-small`. The illustrative fallback rate uses $0.75 input and $4.50 output per million for GPT-5.4 mini. Actual provider billing depends on the model selected and its account and usage policy. OCR consumes Engine compute already budgeted. Vision, audio transcription, paid external research and background model calls are disabled in the model and carry zero scheduled calls. Customer consumer subscriptions confer no assumed API credits. Provider rates are illustrative model inputs. [Embedding pricing](https://developers.openai.com/api/docs/models/text-embedding-3-small) · [Text model pricing](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

Under these assumptions, included file storage ends near 84 workspaces, and uncached egress near 305. Database vector size and retrieval CPU can require an upgrade much earlier than either file quota. Each 10 percentage-point increase in fallback adds about $0.61 per workspace per month to the illustrative customer API invoice. Capture queue age, SQL p95, actual prompt/output tokens, average document parts, combined RSS with OCR and monthly storage/egress before choosing a plan for live customer traffic.
