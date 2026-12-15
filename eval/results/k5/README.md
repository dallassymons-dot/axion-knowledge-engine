# K5 Altrun verification

Expected outcomes were frozen in engine commit `ffbd78e`. The 144 cases represent fictional products and deliberately bounded scenarios. They measure separate tasks. [Machine-readable results](altrun.json)

| Category | Correct / cases | What was verified |
| --- | ---: | --- |
| Actual local OCR | 23/24 (95.83%) | Exact field extraction with local Tesseract 5.5.0. English scan 8/8, German scan 7/8, PNG plate 8/8. The German oil-filter label lost its umlaut and missed the exact match. |
| Native technical table layout | 12/12 | Product-column association, conditions, repeated headers, missing headers, conflicts and footnote abstention |
| Product identification | 24/24 | Exact identity in 8/8 accepted cases, all 8 answerable cases covered, correct ambiguity in 2/2. The other cases yielded clarification or invalid/unknown observations. |
| English/German factual preservation | 12/12 | Exact values from opposite-language evidence, plus a separate real local German broker workflow against an English price list |
| Technical constraints | 24/24 | Exact rational comparisons, units, ranges, compatibility, and unknown/unsupported conditions |
| Supplied transcript interpretation | 16/16 | 10/10 answerable transcripts resolved, the remaining six abstained. Transcription accuracy remains unverified. |
| Fictional external evidence | 16/16 | Two authorised records retained as attributed observations, 14 invalid records rejected |
| Permission and processing controls | 16/16 | Scoped authorisation, provider mismatch, expired and revoked grants, and four K3 diagnostics |

The mixed PDF used native text on page one, OCR on pages two and three, and returned an unreadable diagnostic on the blank fourth page. The separately scored plate used actual local OCR. Fixture vision corroborated an exact identity or suggested a candidate, and source/model forgery and prompt injection were rejected. No genuine vision, speech recognition, external research or live-model evaluation ran. The tested paths had zero incorrect verified OCR values, critical calculation errors, unsupported verified visual claims, fabricated citations, unauthorised provider calls, data disclosures, workspace leaks or processing failures classified as confirmed gaps. These results apply to the tested fixtures and permission checks. Four exploratory French and Italian voltage and pressure questions returned zero selected facts. Neither language meets the initial English/German quality bar.

The native table reconstruction requires explicit headers and strict alignment or delimiters. It preserves recognised row conditions and abstains on uncertain structures. OCR lines carry regions and confidence. OCR is limited to six PDF pages per inspection and 200 pages per PDF, 4 megapixels per image, two concurrent Tesseract children, six seconds per child and a 30-second document inspection deadline. Resource figures in the result measure approximate Node peak RSS and elapsed wall time for the mixed PDF and plate within the evaluation process. Child RSS and hosted capacity have not been measured. PDF rendering uses existing PDF.js and its canvas runtime. Tesseract and the English/German `tessdata_fast` data use Apache-2.0; Tesseract's Leptonica dependency is BSD licensed. OCR callers only need the local binary and trained data. Standard ingestion and health checks work without Tesseract.

## Broker and regression verification

The engine passed 132 tests with local OCR enabled. Type checking and the dependency audit passed. Production-mode startup returned HTTP 200 at `/healthz` and HTTP 404 for multimodal, business and learning preview paths.

The local harness at Dashboard revision [4da768813e16a11d4a6719f866b2350b03bfe232](https://github.com/dallassymons-dot/axion-dashboard-website/tree/4da7688) exercised the real signed broker with GoTrue, PostgREST and PostgreSQL. Storage bytes and AI calls were mocked. D7.2 verified a 20 MiB HTTPS transfer, two staged chunks, 237 passages, atomic replacement and archive. D7.1 and legacy answer and trusted-answer flows passed, alongside the D8 contract and SQL suites. D8's hosted rollout notes place Supabase at Phase 4 and the D7.2 transfer gateway at pending deployment. Vercel reports a ready D8 Dashboard preview for that exact SHA. An exact-name Vercel project search did not identify a Knowledge Engine project. Hosted engine and multimodal execution remain unverified. [Dashboard handover](../../../docs/dashboard-handover-k5.md) · [Vercel preview metadata](https://vercel.com/dcs-ventures/axion/AzvpeaKjLpULbhvHmH6hokBAAM24)

| Regression | Result |
| --- | --- |
| K2.1 full | 160/163 factual and state (98.16%), 153/153 answerable coverage, Recall@10 144/152 (94.74%), gold citation coverage 155/159 (97.48%) |
| K2.1 held-out | 65/66 factual and state (98.48%) |
| K2.1 Norwick | 46/46 |
| K3 Rosenwerk | 133/133 |
| K4 Briar | 54/54 source selection, 59/59 evidence outcomes |

K2.1 used the frozen SQL shortlist replay with mocked providers and persistence. No new forbidden critical claims were observed. [Full replay](k21-all.json) · [Held-out](k21-held.json) · [Norwick](k21-norwick.json) · [K3](k3.json) · [K4](k4.json)

For the actual OCR run install the English and German Tesseract 5 packages and run `npm run eval:k5`. Install Python 3, Pillow, ReportLab and DejaVu Sans Mono to regenerate assets with `python3 eval/fixtures/k5/generate.py`. The verification environment used the English language pack already installed and German `tessdata_fast` 4.1.0 with SHA-256 `19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d` in a user-owned tessdata directory. Development API spend was CHF 0.
