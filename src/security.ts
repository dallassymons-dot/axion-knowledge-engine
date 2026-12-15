import { createHash, createPublicKey } from "node:crypto";
import { jwtVerify } from "jose";
import { z } from "zod";
import { parseKnowledgeRequest } from "./contract.ts";

export type KnowledgeRequest = ReturnType<typeof parseKnowledgeRequest>;
type ErrorCode = "INVALID_REQUEST" | "UNAUTHENTICATED" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" |
  "RATE_LIMITED" | "PROVIDER_UNAVAILABLE" | "PROCESSING_FAILED" | "UNSUPPORTED_VERSION";
export class Fault extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  constructor(code: ErrorCode, status: number, retryable = false) {
    super(code);
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

const assertion = z.object({
  sub: z.string().trim().min(1).max(180),
  workspaceId: z.uuid(),
  operation: z.string(),
  requestId: z.uuid(),
  bodySha256: z.string().regex(/^[a-f0-9]{64}$/),
  jti: z.string().min(1).max(180),
  iat: z.int(),
  exp: z.int(),
});

export function verifyAssertions(issuer: string, keys: Record<string, string>) {
  if (!issuer || Object.keys(keys).length === 0) throw new Error("Hub issuer and verification keys required");
  const pinned = new Map(Object.entries(keys).map(([id, pem]) => {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Hub verification keys must use Ed25519");
    return [id, key];
  }));
  return async (token: string, raw: Buffer) => {
    let claims: z.infer<typeof assertion>;
    try {
      const result = await jwtVerify(token, ({ kid }) => {
        const key = kid && pinned.get(kid);
        if (!key) throw new Error("Unrecognised signing key");
        return key;
      }, { issuer, audience: "axion-knowledge-engine", algorithms: ["EdDSA"], maxTokenAge: 120 });
      claims = assertion.parse(result.payload);
      if (claims.exp <= claims.iat || claims.exp - claims.iat > 120 ||
        createHash("sha256").update(raw).digest("hex") !== claims.bodySha256) throw new Error("Invalid assertion binding");
    } catch {
      throw new Fault("UNAUTHENTICATED", 401);
    }
    return claims;
  };
}

export type VerifyAssertion = ReturnType<typeof verifyAssertions>;

export async function collectBytes(
  stream: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  if (stream) {
    for await (const bytes of stream) {
      size += bytes.length;
      if (size > limit) throw new Fault("INVALID_REQUEST", 400);
      parts.push(Buffer.from(bytes));
    }
  }
  return Buffer.concat(parts, size);
}


// The signed transfer descriptor supplies the exact byte count. Keep one owned buffer.
export async function collectExactBytes(stream: ReadableStream<Uint8Array> | null, size: number) {
  const bytes = Buffer.allocUnsafeSlow(size);
  let offset = 0;
  if (stream) {
    for await (const part of stream) {
      if (offset + part.byteLength > size) throw new Fault("INVALID_REQUEST", 400);
      bytes.set(part, offset);
      offset += part.byteLength;
    }
  }
  if (offset !== size) throw new Fault("INVALID_REQUEST", 400);
  return bytes;
}
