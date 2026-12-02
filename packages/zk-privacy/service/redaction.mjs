import { inspect } from "node:util";
import { scanForWitnessLeak } from "../index.mjs";

export const REDACTED = "[REDACTED_POTENTIAL_WITNESS]";

export function redactValue(value, sentinels = [], seen = new WeakSet()) {
  if (typeof value === "string") {
    return scanForWitnessLeak(value, sentinels).ok ? value : REDACTED;
  }
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (value instanceof Error) {
    const out = { name: value.name, code: value.code, message: redactValue(value.message, sentinels, seen) };
    if (value.cause !== undefined) out.cause = redactValue(value.cause, sentinels, seen);
    return out;
  }
  if (Array.isArray(value)) return value.map(v => redactValue(v, sentinels, seen));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const keyLeak = typeof k === "string" && !scanForWitnessLeak(k, sentinels).ok;
    out[keyLeak ? REDACTED : k] = redactValue(v, sentinels, seen);
  }
  return out;
}

export function createRedactedLogger({ sink = console, sentinels = [], service = "zk-leakage-service" } = {}) {
  const write = (level, event, detail = {}) => {
    const safeDetail = redactValue(detail, sentinels);
    const line = {
      ts: new Date().toISOString(),
      level,
      service,
      event: redactValue(String(event), sentinels),
      detail: safeDetail,
    };
    // Final guard: never emit line if any sentinel leaks through serialization.
    const leak = scanForWitnessLeak(line, sentinels);
    const out = leak.ok ? line : { ts: line.ts, level: "error", service, event: "log.redacted", detail: { originalEvent: "[REDACTED]", reason: "sentinel_detected" } };
    const method = typeof sink[level] === "function" ? level : "log";
    sink[method](JSON.stringify(out));
  };
  return {
    info: (e, d) => write("info", e, d),
    warn: (e, d) => write("warn", e, d),
    error: (e, d) => write("error", e, d),
  };
}

export function safeMetricLabels(labels = {}, allowedKeys = [], allowedValuesByKey = {}) {
  const out = {};
  for (const k of allowedKeys) {
    if (labels[k] === undefined || labels[k] === null) continue;
    const v = String(labels[k]);
    const allowed = allowedValuesByKey[k];
    if (Array.isArray(allowed)) {
      if (allowed.includes(v)) out[k] = v;
      continue;
    }
    // Default: only short enum-like tokens; never free-form/value-derived labels.
    if (/^[a-z0-9_.:-]{1,64}$/i.test(v)) out[k] = v;
  }
  return out;
}

export function inspectSafe(value, sentinels = []) {
  const safe = redactValue(value, sentinels);
  return inspect(safe, { depth: 6, breakLength: 120, compact: false });
}
