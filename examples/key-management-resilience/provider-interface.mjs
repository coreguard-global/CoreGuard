// CoreGuard Key Management & Resilience Reference v0.1
// Provider interface contract. This is a local reference shape, not a
// production HSM/KMS or cloud KMS adapter.
//
// A provider MUST keep private key material inside its boundary. Application
// code receives public metadata, signatures and wrapped keys only.
// A production adapter may implement the same methods on top of SoftHSM2 /
// PKCS#11, OpenBao Transit, or a cloud KMS. Those adapters must pass the same
// conformance scenarios and must document their own non-exportability limits.

export class KmsReferenceError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = "KmsReferenceError";
    this.code = code;
    this.details = details;
  }
}

export const KEY_PROVIDER_METHODS = Object.freeze([
  "createKey",
  "getKey",
  "getPublicKey",
  "listKeys",
  "rotateKey",
  "revokeKey",
  "sign",
  "verify",
  "wrapKey",
  "unwrapKey",
]);

export const PROVIDER_CONTRACT = Object.freeze({
  schema: "coreguard.kms.provider-contract/1",
  methods: KEY_PROVIDER_METHODS,
  key_usages: ["SIGNING", "ENVELOPE"],
  algorithms: { SIGNING: "Ed25519", ENVELOPE: "AES-256-GCM" },
  rules: [
    "Private key material never leaves the provider boundary.",
    "sign() and wrapKey() use the active version and refuse revoked keys.",
    "verify() accepts an explicit historical version (RETIRED) but refuses REVOKED keys.",
    "unwrapKey() accepts the version named in the wrapped key (ACTIVE or RETIRED) but refuses REVOKED keys.",
    "rotateKey() retires the active version and creates the next version under the same keyId.",
    "revokeKey() permanently blocks sign, wrap and unwrap, and makes verify fail closed with KEY_REVOKED.",
    "All malformed verification input returns { ok: false, code } and never throws TypeError.",
  ],
});

export function assertKeyProvider(provider) {
  if (!provider || typeof provider !== "object") {
    throw new KmsReferenceError("PROVIDER_INVALID", "key provider object required");
  }
  if (typeof provider.providerId !== "string" || provider.providerId.length === 0) {
    throw new KmsReferenceError("PROVIDER_INVALID", "providerId required");
  }
  for (const method of KEY_PROVIDER_METHODS) {
    if (typeof provider[method] !== "function") {
      throw new KmsReferenceError("PROVIDER_INVALID", `provider method missing: ${method}`);
    }
  }
  return provider;
}

// Base class that makes an incomplete adapter fail loudly at call time.
export class KeyProvider {
  constructor(providerId) {
    this.providerId = providerId;
  }
}

for (const method of KEY_PROVIDER_METHODS) {
  KeyProvider.prototype[method] = function notImplemented() {
    throw new KmsReferenceError("PROVIDER_NOT_IMPLEMENTED", `${method} is not implemented by ${this.providerId}`);
  };
}
