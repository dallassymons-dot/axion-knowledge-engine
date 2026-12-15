# Dashboard handover — Knowledge Engine K5

Dashboard [4da768813e16a11d4a6719f866b2350b03bfe232](https://github.com/dallassymons-dot/axion-dashboard-website/tree/4da768813e16a11d4a6719f866b2350b03bfe232) adds image attachments, browser dictation, model selection, consent and customer API billing to General AI Assistants. That feature uses the existing signed `knowledge.v1` retrieval receipt and its own disclosure controls. It supplies no Tech Desk attachment, provider, transcription, external research, OCR or evidence-persistence capability. Reuse its applicable controls and provider configuration under separate Tech Desk authorisation.

## Signed inputs and temporary attachments

Today Tech Desk accepts signed text questions and privately ingests registered documents. Associate at most one temporary attachment or authorised transcript with the upcoming signed `answer` request in the Hub before admission. Retain the v1 public request and response. The Hub should explicitly negotiate proposed capabilities and grant only the operations allowed for the bound actor, session, workspace, request and file purpose.

```ts
type Scope = { workspaceId: UUID; actorId: UUID; requestId: UUID };
type GetInputs = {}; // Scoped by the existing admitted capability.
type ReadInputs = {
  attachment?: Scope & { attachmentId: UUID; versionId: UUID; digest: Hex64;
    mime: "image/png" | "image/jpeg" | "application/pdf"; bytes: number;
    purpose: "question" | "ingestion"; receivedAt: ISOTime; expiresAt: ISOTime;
    allowed: boolean; current: boolean; transferTicket: Hex128 };
  transcript?: Scope & { ref: UUID; text: string; language: "en" | "de" | "mixed";
    observedAt: ISOTime; expiresAt: ISOTime; allowed: boolean; current: boolean; uncertain: boolean };
  providerGrants: ProviderGrant[];
};
```

Use an exact, configured HTTPS transfer origin, short-lived single-purpose tickets and the existing D7.2 request/lease protections where applicable. The metadata names authorised bytes by size and SHA-256. Recheck scope, owner, consent, purpose, expiry and revocation when issuing the ticket, serving the bytes and persisting references. Match MIME with bytes. Limit images to 5 MiB, 2,600 pixels per edge and 4 megapixels, bound PDFs to 20 MiB and transcripts to 2,500 characters. Keep temporary attachments out of company indexing. Propose a 15-minute TTL with bounded cleanup, deletion on revoke and no raw-audio persistence. For media beyond the existing D8 browser flow, obtain explicit consent in Tech Desk and consume server-side only. Notify callers if the input is unreadable, unavailable or unsupported.

## Provider execution and external research

```ts
type ProviderGrant = Scope & { grantId: string; capability: "text" | "embeddings" | "vision" |
  "ocr" | "transcription" | "research"; provider: string; model: string;
  allowed: boolean; consent: boolean; expiresAt: ISOTime; inputLimit: number;
  timeoutMs: number; remainingCalls: number;
  allowedData: "public_product_code" | "approved_attachment" | "approved_text" | "approved_audio" };
type ProviderFailure = { status: "denied" | "unavailable" | "expired" | "rate_limited" | "unsupported" };
type ObserveImage = { grantId: string; attachmentId: UUID; versionId: UUID; digest: Hex64; purpose: "equipment_observations" };
type ObservedImage = Scope & { attachmentId: UUID; versionId: UUID; digest: Hex64; method: "broker_vision";
  provider: string; model: string; features: string[]; observedAt: ISOTime };
type Transcribe = { grantId: string; audioRef: UUID; language: "en" | "de" | "mixed" };
type Transcribed = NonNullable<ReadInputs["transcript"]>;
type Research = { grantId: UUID; publicProductCode: string; purpose: "official_product_documentation"; limit: 3 };
type Researched = { records: (Scope & { grantId: UUID; ref: UUID; foundBy: "authorised_hub_research";
  allowed: boolean; url: string; fetchedUrl: string; redirected: false; title: string; excerpt: string;
  productCode: string; authority: "manufacturer" | "standards_body" | "authorised_supplier";
  publishedAt?: ISODate; retrievedAt: ISOTime })[] };
```

Each provider response is its success type or `ProviderFailure`. Keep credentials, entitlements, budget reservation, policy and inference in the Hub. Require an exact grant, provider and model per operation. Cap feature strings to eight of 60 characters, requests per grant to eight and wall time to 40 seconds. Recheck consent and grant immediately before execution. Reuse authorised D8 metering when suitable, recording scope, method, input/output units and outcome without storing private payloads in usage logs. Prefer the engine's local OCR. Voice providers may return uncertain spans, which the Hub can project to the transcript-level `uncertain` flag until a richer coordinated contract exists.

Research validates a public product code against an explicit grant and a registered host/authority mapping. Allow only official documentation searches within that bound. The Hub must resolve and pin allowed public addresses, reject private, reserved and loopback addresses and redirects, and enforce bounded transport, response types, sizes and result count. Disallow free-text queries containing customer identifiers or private records. Return the exact URL served, an extract no longer than 1,000 characters and retrievable attestation. Recheck grants before access or replay. Research remains unapproved and offers no external write or unrestricted fetch.

## Verified observations and persistence

D7.1 persists document passages. D7.2 publishes text as existing passages. Introduce scoped, versioned observation storage before publishing OCR-derived passages or displaying photo/research citations.

```ts
type SaveObservations = {
  versionId: UUID; digest: Hex64;
  observations: ({ kind: "ocr"; pageNumber: number; width: number; height: number;
    region: { x: number; y: number; width: number; height: number };
    text: string; confidence: number; method: "local_tesseract" } |
    { kind: "visual" | "external"; observationRef: UUID })[];
};
type SavedObservations = { observationRefs: UUID[] };
type SaveObservedAnswer = { conversationId: UUID; documentCitations: Citation[];
  observations: { ref: UUID; relationship: "attributed_observation" }[];
  verifiedClaims: { id: string; documentCitations: Citation[] }[] };
type SavedObservedAnswer = { messageId: UUID };
```

Bind OCR rows to a leased document version, byte digest and active ingestion attempt, and commit observation refs with version activation. Tag OCR values, confidence and page coordinates as observations pending independent confirmation. Scope questions and research records to the admitted request. Validate each observation reference against a permissible, current input and each verified claim against independent company evidence. Maintain private region access via the current document or attachment ACL. Version replacement, archive and revocation must deny stale replay and remove the evidence from current lookup. Use idempotency keyed by signed request and version. Keep existing v1/D7.1 citations for verified document facts and negotiate separate details before exposing new evidence.

Verify forged references, MIME and pixel limits, mixed scanned PDFs, confidence and conflicting variants, scope or consent changes between admission and save, temporary cleanup, audio caps, deny paths, provider billing, private-address and redirect rejection, and publication/replay after replacement or archive. K3 persistence and K4 reads and business citations retain their existing handovers. Keep feature flags gated until the signed hosted D7.2 pilot and each authorised provider path pass. [K3](dashboard-handover-k3.md) · [K4](dashboard-handover-k4.md) · [Dashboard rollout](https://github.com/dallassymons-dot/axion-dashboard-website/blob/4da7688/docs/ai-assistants-d8.md)

## Engine pilot runtime

Run `npm ci` and `npm start` on Node.js 24 with worker threads and PDF.js's native canvas package. Configure the signed Hub issuer and admission credential, and use the separate HTTPS transfer origin described in the D7.2 handover. Preserve the 180-second engine ingestion deadline and allow the Hub's 195-second ingest request window at the proxy. For the OCR pilot install Tesseract 5 with `eng` and `deu` trained data, run the documented OCR tests on the target host, and confirm that the runner can terminate child processes on cancellation. The local run peaked near 200 MiB in Node alone. Size the pilot using measured combined process and child RSS before enabling concurrent scan requests. The existing engine health route provides a startup probe. [Engine setup and verification](../README.md)
