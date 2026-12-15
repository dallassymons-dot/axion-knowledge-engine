import { AsyncLocalStorage } from "node:async_hooks";
import { performance } from "node:perf_hooks";

type Phase = "broker" | "retrieve" | "trusted" | "provider" | "claim" | "transfer" | "extract" | "embed" | "publication" | "ocr" | "retry";
type Span = { calls: number; ms: number; failed: number };
export type Trace = {
  operation?: string; requestId?: string; admission?: "overload" | "workspace_limit" | "ingestion_limit" | "draining";
  result?: string;
  phases: Partial<Record<Phase, Span>>;
};
export const traces = new AsyncLocalStorage<Trace>();

export async function measured<T>(phase: Phase, action: () => Promise<T>): Promise<T> {
  const trace = traces.getStore();
  if (!trace) return action();
  const start = performance.now();
  const span = trace.phases[phase] ??= { calls: 0, ms: 0, failed: 0 };
  span.calls++;
  try { return await action(); }
  catch (error) { span.failed++; throw error; }
  finally { span.ms += performance.now() - start; }
}

export function operationLimit(setting: string, maximum: number) {
  const configured = process.env[setting];
  if (configured === undefined) return maximum;
  const limit = Number(configured);
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw new Error(`Invalid ${setting} limit`);
  return limit;
}
