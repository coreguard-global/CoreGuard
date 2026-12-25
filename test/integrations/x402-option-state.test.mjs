import test from "node:test";
import assert from "node:assert/strict";

import {
  OPTION_STATE_SPEC,
  OPTION_STATES,
  OPTION_STATE_CODES,
  jcsStringify,
  nameOptionsList,
  classifyOptionState,
  compareOptionLists,
  resolveOption,
} from "../../packages/x402/option-state.mjs";

const accepts = [
  { scheme: "exact", network: "base", asset: "USDC", amount: "500", payTo: "0xAAA" },
  { scheme: "exact", network: "base", asset: "USDC", amount: "1000", payTo: "0xBBB" },
];

test("option state: JCS is stable across key order", () => {
  const a = jcsStringify({ b: 1, a: { y: 2, x: 3 } });
  const b = jcsStringify({ a: { x: 3, y: 2 }, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":{"x":3,"y":2},"b":1}');
  assert.throws(() => jcsStringify({ a: undefined }), /undefined/);
  assert.throws(() => jcsStringify({ a: NaN }), /non-finite/);
});

test("option state: named list has a digest and unnameable list never gets a digest", () => {
  const named = nameOptionsList(accepts);
  assert.equal(named.spec, OPTION_STATE_SPEC);
  assert.equal(named.state, OPTION_STATES.NAMED);
  assert.match(named.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(named.canonical, "rfc8785");

  const unnameable = nameOptionsList([{ amount: NaN }]);
  assert.equal(unnameable.state, OPTION_STATES.UNNAMEABLE);
  assert.equal(unnameable.digest, null);
  assert.match(unnameable.reason, /non-finite/);

  const absent = nameOptionsList(undefined);
  assert.equal(absent.state, OPTION_STATES.ABSENT);
  assert.equal(absent.digest, null);
});

test("option state: state in digest slot or digest beside unnameable is INVALID_STATE", () => {
  const stateInDigest = classifyOptionState({ digest: "NAMED" });
  assert.equal(stateInDigest.code, OPTION_STATE_CODES.INVALID_STATE);
  assert.equal(stateInDigest.reason, "state_in_digest_slot");

  const digestWithUnnameable = classifyOptionState({ state: "UNNAMEABLE", digest: "sha256:" + "0".repeat(64) });
  assert.equal(digestWithUnnameable.code, OPTION_STATE_CODES.INVALID_STATE);
  assert.equal(digestWithUnnameable.reason, "digest_beside_unnameable");

  const namedWithoutDigest = classifyOptionState({ state: "NAMED", digest: null });
  assert.equal(namedWithoutDigest.code, OPTION_STATE_CODES.INVALID_STATE);
  assert.equal(namedWithoutDigest.reason, "named_without_digest");
});

test("option state: two unnameable lists never compare equal", () => {
  const a = nameOptionsList([{ amount: NaN }]);
  const b = nameOptionsList([{ amount: Infinity }]);
  const cmp = compareOptionLists(a, b);
  assert.equal(cmp.code, OPTION_STATE_CODES.UNKNOWN_HOLDS);
  assert.equal(cmp.equal, null);
  assert.equal(cmp.reason, "unnameable");
  assert.equal(cmp.reserveHeld, true);
});

test("option state: named list comparison separates same from moved", () => {
  const a = nameOptionsList(accepts);
  const b = nameOptionsList(accepts.map((x) => ({ ...x })));
  assert.equal(compareOptionLists(a, b).code, OPTION_STATE_CODES.SAME_LIST);
  const moved = nameOptionsList([...accepts, { scheme: "exact", network: "base", asset: "USDC", amount: "1500", payTo: "0xCCC" }]);
  assert.equal(compareOptionLists(a, moved).code, OPTION_STATE_CODES.LIST_MOVED);
});

test("option state: named-but-unresolvable is separate from unnameable and absent", () => {
  const entry = accepts[0];
  const digest = nameOptionsList([entry]).digest;
  const found = resolveOption({ optionState: OPTION_STATES.NAMED, optionDigest: digest, accepts });
  assert.equal(found.code, OPTION_STATE_CODES.RESOLVABLE);
  assert.equal(found.resolve, "present");

  const stale = resolveOption({ optionState: OPTION_STATES.NAMED, optionDigest: nameOptionsList([{ other: 1 }]).digest, accepts });
  assert.equal(stale.code, OPTION_STATE_CODES.NAMED_BUT_UNRESOLVABLE);
  assert.equal(stale.reserveHeld, true);

  const unnameable = resolveOption({ optionState: OPTION_STATES.UNNAMEABLE, optionDigest: null, accepts });
  assert.equal(unnameable.code, OPTION_STATE_CODES.UNNAMEABLE);
  assert.equal(unnameable.resolve, "unnameable");
  assert.equal(unnameable.reserveHeld, true);

  const absent = resolveOption({ optionState: OPTION_STATES.ABSENT, optionDigest: null, accepts });
  assert.equal(absent.code, OPTION_STATE_CODES.ABSENT);
});
