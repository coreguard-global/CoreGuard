// CoreGuard Execution Assurance — gated end-to-end flow with an operator
// resume guard. Synthetic fixtures only.
//
// A flow starts from one CoreGuard authorization decision. Only an ALLOW
// decision may ever produce offer / acceptance / execution / handover (packet)
// artifacts. HOLD and DECLINE persist a terminal, non-resumable state and
// create no chain artifact. Resume re-checks the stored decision bytes, so
// editing the state file cannot turn a blocked flow into an executable one.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAssuranceBundle, digest, writePack } from "./assurance.mjs";
import { canonicalJson, decide } from "../aer1-decision-binding/emit.mjs";

export const FLOW_STATE_SCHEMA = "coreguard.execution-assurance.flow-state/1";
export const FORBIDDEN_FLOW_ARTIFACTS = Object.freeze(["offer.json", "acceptance.json", "execution.json", "packet.json"]);
const FLOW_VERDICTS = new Set(["allow", "hold", "decline"]);

export class FlowError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "FlowError";
    this.code = code;
  }
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
}

function writeState(flowDir, state) {
  const bytes = jsonBytes(state);
  writeFileSync(join(flowDir, "flow-state.json"), bytes);
  return digest(bytes);
}

function readState(flowDir) {
  const statePath = join(flowDir, "flow-state.json");
  const decisionPath = join(flowDir, "decision.json");
  let state;
  let decisionBytes;
  try {
    state = JSON.parse(readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    decisionBytes = readFileSync(decisionPath);
  } catch (error) {
    throw new FlowError("FLOW_STATE_INVALID", `flow state or decision record cannot be read: ${error?.message ?? error}`);
  }
  if (state?.schema !== FLOW_STATE_SCHEMA || typeof state.decision_hash !== "string") {
    throw new FlowError("FLOW_STATE_INVALID", "flow state schema is not recognized");
  }
  const actualHash = digest(decisionBytes);
  if (actualHash !== state.decision_hash) {
    throw new FlowError("FLOW_STATE_INVALID", "stored decision bytes do not match the state decision_hash");
  }
  let decision;
  try {
    decision = JSON.parse(decisionBytes.toString("utf8"));
  } catch {
    throw new FlowError("FLOW_STATE_INVALID", "stored decision is not valid JSON");
  }
  if (canonicalJson(decision) !== decisionBytes.toString("utf8")) {
    throw new FlowError("FLOW_STATE_INVALID", "stored decision bytes are not canonical JSON");
  }
  return { state, decision, decisionBytes };
}

/** List any forbidden chain artifact present under dir (recursive). */
export function findForbiddenFlowArtifacts(dir) {
  const found = [];
  if (!existsSync(dir)) return found;
  const walk = (current) => {
    for (const entry of readdirSync(current)) {
      const p = join(current, entry);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (FORBIDDEN_FLOW_ARTIFACTS.includes(entry)) found.push(relative(dir, p));
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * Start one gated flow. ALLOW creates only the decision record and a
 * READY_FOR_EXECUTION state. HOLD and DECLINE create only the decision record
 * and a terminal BLOCKED_* state; no offer / acceptance / execution / handover
 * artifact is created.
 */
export function startAssuranceFlow({ outDir, request = {} } = {}) {
  if (!outDir) throw new FlowError("FLOW_OUT_DIR_REQUIRED", "outDir is required");
  const flowDir = resolve(outDir);
  if (existsSync(join(flowDir, "flow-state.json"))) {
    throw new FlowError("FLOW_ALREADY_STARTED", "flow-state.json already exists; start a new flow directory instead of overwriting one");
  }
  const verdict = request.verdict ?? "allow";
  if (!FLOW_VERDICTS.has(verdict)) {
    throw new FlowError("INVALID_VERDICT", `flow verdict must be allow, hold or decline; got ${JSON.stringify(verdict)}`);
  }
  const { decision, bytes, outputHash } = decide({ ...request, verdict });
  mkdirSync(flowDir, { recursive: true });
  writeFileSync(join(flowDir, "decision.json"), bytes);
  const terminal = verdict !== "allow";
  const status = verdict === "allow" ? "READY_FOR_EXECUTION" : verdict === "hold" ? "BLOCKED_HOLD" : "BLOCKED_DECLINE";
  const reason = verdict === "hold"
    ? "HOLD blocks execution; this flow is terminal and must not resume. Resolve the decision through policy instead."
    : verdict === "decline"
      ? "DECLINE blocks execution; this flow is terminal and must not resume."
      : "ALLOW: the decision permits execution; resume creates the bound chain once.";
  const state = {
    schema: FLOW_STATE_SCHEMA,
    flow_id: decision.id,
    verdict,
    decision_id: decision.id,
    decision_hash: outputHash,
    decision_file: "decision.json",
    status,
    terminal,
    resumable: !terminal,
    reason,
    artifacts: { pack_dir: terminal ? null : "pack", created: false, files: [] },
    anchor_file: null,
    pins: null,
  };
  writeState(flowDir, state);
  const forbidden = findForbiddenFlowArtifacts(flowDir);
  if (forbidden.length > 0) throw new FlowError("FLOW_ARTIFACT_LEAK", `unexpected chain artifacts: ${forbidden.join(", ")}`);
  return { flowDir, state, decision, decisionBytes: bytes, artifactsCreated: false, forbiddenArtifacts: forbidden };
}

/**
 * Resume a gated flow. Only an ALLOW decision saved as READY_FOR_EXECUTION may
 * proceed. A terminal HOLD or DECLINE flow is refused, and the stored decision
 * bytes are re-checked so a hand-edited state file cannot bypass the block.
 */
export function resumeAssuranceFlow({ dir, ...options } = {}) {
  if (!dir) throw new FlowError("FLOW_DIR_REQUIRED", "dir is required");
  const flowDir = resolve(dir);
  const { state, decision, decisionBytes } = readState(flowDir);
  if (state.terminal === true || state.resumable !== true || state.status !== "READY_FOR_EXECUTION") {
    throw new FlowError("FLOW_TERMINAL_BLOCKED", `flow is ${state.status}; a ${state.verdict?.toUpperCase?.() ?? "blocked"} flow is terminal and cannot be resumed`);
  }
  if (decision.verdict !== "allow") {
    throw new FlowError("FLOW_DECISION_NOT_ALLOWED", `stored decision verdict is ${JSON.stringify(decision.verdict)}; only allow may produce offer, acceptance, execution or handover artifacts`);
  }
  const packDir = join(flowDir, "pack");
  const anchorPath = join(flowDir, "trust-anchor.json");
  if (existsSync(packDir) || existsSync(anchorPath)) {
    throw new FlowError("FLOW_OUTPUT_EXISTS", "pack or anchor already exists; refusing to overwrite existing output");
  }
  const bundle = buildAssuranceBundle({ decisionRequest: { ...decision, verdict: "allow" }, ...options });
  if (!bundle.records.decisionBytes.equals(decisionBytes)) {
    throw new FlowError("FLOW_DECISION_MISMATCH", "rebuilt decision bytes differ from the stored decision bytes");
  }
  writePack(packDir, bundle.packFiles);
  writeFileSync(anchorPath, bundle.anchorBytes);
  const nextState = {
    ...state,
    status: "COMPLETED",
    terminal: true,
    resumable: false,
    reason: "ALLOW: execution chain created once; the completed flow cannot be resumed",
    artifacts: { pack_dir: "pack", created: true, files: Object.keys(bundle.packFiles).sort() },
    anchor_file: "trust-anchor.json",
    pins: { anchor_pin: bundle.pins.anchorPin, manifest_pin: bundle.pins.manifestPin },
  };
  writeState(flowDir, nextState);
  return { flowDir, packDir, anchorPath, state: nextState, bundle, artifactsCreated: true, pins: bundle.pins };
}

function parseArgs(argv) {
  const out = { command: argv[0], outDir: null, dir: null, verdict: "allow" };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--out") out.outDir = next();
    else if (a === "--dir") out.dir = next();
    else if (a === "--verdict") out.verdict = next();
    else throw new FlowError("INVALID_ARGUMENT", `unknown argument ${a}`);
  }
  if (out.command === "start" && !out.outDir) throw new FlowError("INVALID_ARGUMENT", "start requires --out <dir>");
  if (out.command === "resume" && !out.dir) throw new FlowError("INVALID_ARGUMENT", "resume requires --dir <dir>");
  if (!["start", "resume"].includes(out.command)) throw new FlowError("INVALID_ARGUMENT", "command must be start or resume");
  return out;
}

function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
    if (args.command === "start") {
      const result = startAssuranceFlow({ outDir: args.outDir, request: { verdict: args.verdict } });
      console.log(`FLOW STARTED: status=${result.state.status} verdict=${result.state.verdict} artifacts_created=0`);
      return 0;
    }
    const result = resumeAssuranceFlow({ dir: args.dir });
    console.log(`FLOW RESUMED: status=${result.state.status} artifacts_created=${result.state.artifacts.files.length}`);
    return 0;
  } catch (error) {
    const code = error instanceof FlowError ? error.code : "FLOW_ERROR";
    process.stderr.write(`FLOW: REFUSED ${code}: ${error?.message ?? error}\n`);
    return error instanceof FlowError && ["FLOW_TERMINAL_BLOCKED", "FLOW_DECISION_NOT_ALLOWED"].includes(error.code) ? 2 : 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(main(process.argv.slice(2)));
}
