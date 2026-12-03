// PROTOTYPE: lexical cryptographic algorithm inventory for PQC readiness planning.
// Never claims post-quantum readiness or security certification.
const PATTERNS = [
  ["Ed25519", /\bed25519\b/gi],
  ["ECDSA", /\becdsa\b/gi],
  ["secp256k1", /\bsecp256k1\b/gi],
  ["RSA", /\brsa(?:[-_]?(?:1024|2048|3072|4096))?\b/gi],
  ["ML-DSA/Dilithium", /\b(?:ml[-_]?dsa(?:[-_]?(?:44|65|87))?|dilithium[235]?)\b/gi],
];

export function scanPqcReadiness(source) {
  if (typeof source !== "string") {
    return {
      status: "PROTOTYPE",
      verdict: "NOT_VERIFIED",
      inventory: [],
      not_verified: ["Source text unavailable"],
    };
  }
  const inventory = PATTERNS.flatMap(([algorithm, re]) => {
    const count = [...source.matchAll(re)].length;
    return count ? [{ algorithm, count }] : [];
  });
  return {
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    inventory,
    not_verified: ["Runtime usage and cryptographic security not established by lexical scan"],
    crypto_agility_note:
      "Classical signatures (Ed25519, ECDSA, secp256k1, RSA) are not post-quantum secure. Isolate signing interfaces, inventory keys and dependencies, and plan a validated migration. ML-DSA/Dilithium mentions do not prove readiness.",
  };
}
