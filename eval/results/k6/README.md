# K6 performance and reliability results

K5 reference commit `21cd6aa2e4bab9df8aba88148653c28b87acf2ee` was measured on the same Linux x64 Cloud instance as K6. The container had two CPU-equivalents of quota on an Intel Xeon Platinum 8573C, an 8 GiB cgroup memory limit, Node v24.22.3 and Tesseract 5.5.0. Process-tree RSS is sampled every 20 ms and includes children. Shared pages can contribute to more than one process's RSS. Worker threads are part of Node RSS. Timings include the local runtime and fixture overhead declared below.

## What changed

- Exact-product matching reuses parsed rows inside one already authorised request. The engine computes only needed attribute matches, groups facts once, and parses each authorised follow-up turn once. Candidate limit 16, conflict handling, citation validation and permissions stay in force.
- Embedding batches remain sequential with at most eight inputs. Large publications stage bounded chunks as records become available, with contiguous ordinals, exact canonical digests and a final manifest. Small results continue through atomic single-request completion. Verified HTTP transfers allocate an exact-size buffer, and ingestion moves owned bytes to the worker after hashing. Caller-owned buffers retain their previous behaviour.
- OCR reuses successful or unreadable results for matching rendered bytes and DPI within one authorised PDF inspection, with the correct page number attached on reuse. The cache is limited to six entries and expires when the inspection finishes. The German oil-filter label still misses the umlaut. The K5 language-order comparison recovered the umlaut at some resolutions but introduced a product-code error, so K6 kept the original settings. No cross-request cache or automatic correction was introduced.
- The Engine bounds pre-authentication work, signed workspace work, ingestion, extraction and OCR. Separate ingestion caps preserve interactive capacity. Saturated calls receive a retryable response with zero local queue. Shutdown stops admissions, drains, then aborts outstanding callbacks and workers. Lease-owned failed or ambiguous publication stays recoverable through Hub state.
- Opt-in structured logs expose operation/phase duration, results, overload reason, active counts, RSS, and retry counts. They use only verified request UUIDs and omit payload content and credentials.

## Reproduction

```sh
ref=$(mktemp -d)
git archive 21cd6aa | tar -x -C "$ref"
ln -s "$PWD/node_modules" "$ref/node_modules"
python3 tests/integration/large-workbook.py tests/fixtures/distribution.xlsx /tmp/k6-large.xlsx
python3 eval/k6/repeat-scan.py /tmp/k6-repeat.pdf
export AXION_BENCH_WORKBOOK=/tmp/k6-large.xlsx AXION_BENCH_SCAN=/tmp/k6-repeat.pdf
# Set AXION_OCR_TESSDATA if the English and German Tesseract files are outside the default path.
for workload in answer extract http ingest ocr ocr-repeat; do
  AXION_BENCH_ENGINE="$ref" python3 eval/k6/sample.py node eval/k6/run.mjs "$workload" > "/tmp/k6-before-$workload.json"
  python3 eval/k6/sample.py node eval/k6/run.mjs "$workload" > "/tmp/k6-after-$workload.json"
done
python3 eval/k6/sample.py node eval/k6/run.mjs mixed
AXION_BENCH_OCR_CONCURRENCY=2 python3 eval/k6/sample.py node eval/k6/run.mjs ocr
AXION_REFERENCE_ENGINE_SOURCE="$ref" AXION_REFERENCE_PERF_OUT=/tmp/k6-signed-before.jsonl \
  AXION_HTTP_PERF_OUT=/tmp/k6-signed-after.jsonl AXION_SQL_PERF_OUT=/tmp/k6-postgres.jsonl \
  AXION_D71=true AXION_D72=true bash tests/integration/run.sh /path/to/dashboard 0e72508
```

The answer microbenchmark uses 2,400 scored assessments and 240 warm-ups over 16-candidate shortlists. HTTP simulation uses real Ed25519 request verification, three workspace scopes, 8 ms per fixture Hub callback, 10 warm-ups and 160 offered requests at each concurrency. It prebuilds 32 shortlists per workspace. The SQL harness creates the full indexed passage counts separately. The large-ingestion fixture uses the same 20 MiB workbook, 237 passages, 1,536 dimensions and two published chunks, with ten measured jobs after one warm-up. The OCR fixtures use five mixed PDFs with two readable scans and a blank page, and three four-page PDFs with equivalent raster pages. The extraction sweep uses native PDF, DOCX, small XLSX, CSV, Markdown and UTF-8 text, with four samples and one warm-up each. OCR uses actual local child processes. HTTP and embedding fixture delays are independent of actual provider latency. The release has no hosted or real provider timing samples.

## Quality and compatibility

The K2.1 replay used the same frozen, locally exported D7.1 shortlists and mocked persistence/provider responses as K5. Factual and state accuracy stayed **160/163 (98.16%)** overall and **65/66 (98.48%)** held-out. Norwick stayed **46/46**. Answerable coverage stayed **153/153**, Recall@10 **144/152 (94.74%)** and gold citations **155/159 (97.48%)**. The full replay recorded the same **157 simulated provider calls** and **1,819 approximate context input tokens**. Live token usage, provider output tokens and hosted costs were unmeasured. [Overall](k21-all.json) · [Held-out](k21-held.json) · [Norwick](k21-norwick.json)

K3 remained **133/133**, K4 **54/54** source selection and **59/59** outcomes, and K5 **23/24** local OCR fields, **12/12** layout, **24/24** identification and **24/24** constraints. All 140 engine tests passed, including actual in-flight OCR cancellation. Tests cover abort and drain, workspace limits, request-local source identity, delayed or failed providers, D7.2 lost acknowledgements and incomplete staging, media validation and lease scope. Zero new forbidden claims, tested cross-workspace leaks, duplicate or partially visible publications, test-process crashes, or new provider calls were observed. [K3](k3.json) · [K4](k4.json) · [K5](k5.json)

[Dashboard handover](../../../docs/dashboard-handover-k6.md) · [Commercial scenario model](../../../docs/k6-cost.md)

## Dashboard D10 local integration

The real signed HTTP workflow ran K5 and K6 against Dashboard revision `0e72508c117e44f8d7e236928868653279d57262` with the same local Hub, GoTrue, PostgREST, PostgreSQL and D7.2 transfer services. Storage bytes and AI responses were fixtures. The preserved single-request, staged and legacy paths passed, including cross-workspace denial, atomic version replacement, archive and trusted answer revocation. The run passed 23 contract tests and all ten Dashboard SQL suites, including the D9 pilot and D10 Storage admission tests. The D10 storage metadata shim exists only in the disposable test harness.

| Signed local workload | K5 | K6 |
| --- | ---: | ---: |
| Answer median, 20 single-offer samples after two warm-ups | 1.60 s | 1.46 s |
| Answer p95 | 2.96 s | 2.04 s |
| D7.2 20 MiB replacement, one job per revision | 14.51 s | 9.10 s |
| Published passages / staged chunks | 237 / 2 | 237 / 2 |

The signed comparison was one sequential rehearsal. The timings include Dashboard development-server and PostgreSQL overhead and may benefit from later-run warming. They demonstrate the local workflow and do not establish customer latency. [K5 signed timings](before-signed-http.json) · [K6 signed timings](after-signed-http.json)

The full 250,000-passage setup exhausted the disposable Docker disk allowance. The full-sentence SQL run across the 5,000- and 50,000-passage fixtures also hit the 160-second aggregate statement deadline. Neither run yielded valid per-query samples. The exact-SKU SQL version isolates indexed retrieval with a 5,000-vector semantic slice per workspace and should be used to reproduce the measured storage-scale subset. Neither scenario proves performance with a full 250,000-vector tenant.

## Local measurements and targets

| Workload | K5 | K6 | Interpretation |
| --- | ---: | ---: | --- |
| Deterministic answer p50 / p95 / p99 | 0.28 / 1.76 / 2.79 ms | 0.22 / 1.53 / 2.87 ms | Median improved 21%. The p95 improved 13%, below the 20% target. |
| Deterministic throughput / Node CPU | 2,017/s / 1.35 s | 2,257/s / 1.20 s | Fixed 2,400-case workload |
| Isolated 20 MiB workbook median | 1.26 s | 0.83 s | Ten jobs per build, with the same 30 fixture embedding calls and two stages per job |
| Isolated workbook peak process tree | 389.6 MiB | 345.8 MiB | Down 11%, below the 20% memory target |
| Actual mixed-PDF OCR median | 8.57 s | 5.97 s | Five inspections per revision. Sampled peak tree RSS declined from 328 to 280 MiB. |
| Actual repeated-page OCR median | 6.09 s | 3.16 s | Nine page results reused across three inspections. The same 12 pages remained readable. |
| Concurrent mixed-PDF OCR | — | 6/6 at concurrency two | Peak tree RSS 422 MiB, including a 147 MiB sampled child-process peak |
| Mock-delay, concurrency one p95 | 68.26 ms | 63.21 ms | 160/160 successful in each run |
| Mock-delay, concurrency five p95 | 80.90 ms | 113.61 ms | 160/160 successful in each run. This load profile did not improve. |

The 20 MiB workload used **30 embedding calls per job before and after**, with identical text inputs and no additional generation. Redundant provider token consumption did not fall on the measured workload. The measured gains concern deterministic processing, transport, publication and repeated local OCR. [Answer before](before-answer.json) · [Answer after](after-answer.json) · [Ingestion before](before-ingest.json) · [Ingestion after](after-ingest.json) · [OCR before](before-ocr.json) · [OCR after](after-ocr.json) · [Repeated OCR before](before-ocr-repeat.json) · [Repeated OCR after](after-ocr-repeat.json) · [Concurrent OCR](after-ocr-concurrent.json)

Five simultaneous answer offers were the highest tested load point with zero backpressure in the mock-delay run, at approximately **70 successful answers/second**. At 10 and 25 offers, K6 completed **85/160** and **48/160**; every other response was an intentional 429. Throughput including rejected requests is not service capacity. The 80/20 mixed scenario at five offers completed **128 answers and nine ingestions** from 160 offers, with 23 retryable ingestion limits. No unexpected errors or crashes were recorded. Hosted capacity still requires signed load with real provider and SQL latency. [HTTP baseline](before-http.json) · [HTTP K6](after-http.json) · [Mixed K6](after-mixed.json)

| Fictional scale | Indexed passages / documents | Exact-SKU samples | Median | p95 |
| --- | ---: | ---: | ---: | ---: |
| Small, 10-employee scenario | 5,000 / 100 | 24 | 732 ms | 2,098 ms |
| Medium, 50-employee scenario | 50,000 / 1,000 | 12 | 7,926 ms | Sample too small |
| Larger, 200-employee scenario | 250,000 / 5,000 | — | — | Disk limit during fixture setup |

The PostgreSQL 17/pgvector image digest was sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061. The PostgreSQL test called the D10 D7.1 retrieval function directly, with a 5,000-vector slice per tenant and a distinct authorised actor per workspace. Both measured scenarios found the exact SKU on every probe and leaked zero foreign passages. The 50,000-passage result identifies the database shortlist and authorisation path as the primary scaling work for K7. [Raw SQL timings](postgres.json)


## Production packaging

The production Docker target built with Node v24.22.3 and ran inside a 1 GiB, 2-CPU, read-only container as UID 1000. The health and readiness routes returned HTTP 200, and SIGTERM drained and exited with status 0. The optional OCR image also built and extracted both scanned pages as UID 1000 with Debian Tesseract 5.3.0 and English/German data. The bare production-mode service passed startup and graceful termination. Hosted Engine and transfer execution remain unverified.
