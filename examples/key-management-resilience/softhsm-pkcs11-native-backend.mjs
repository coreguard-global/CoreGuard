// Native PKCS#11 backend for SoftHsmPkcs11Provider, using SoftHSM2 as a
// software token through a native PKCS#11 binding (pkcs11js).
//
// HONEST BOUNDARY: SoftHSM2 is a software PKCS#11 implementation that stores
// its token in local files. It is SOFTWARE SIMULATION, not a physical HSM, not
// a managed KMS and not production key custody. This module is opt-in: the
// caller injects the `pkcs11js` binding and the local SoftHSM2 module path, so
// no native dependency is bundled with CoreGuard.
//
// The backend implements the port consumed by SoftHsmPkcs11Provider:
// generateSigningKey / generateEnvelopeKey / signEd25519 / wrapAesGcm /
// unwrapAesGcm / destroyObject / dispose. Private Ed25519 keys and AES-256
// secret keys are created with CKA_SENSITIVE=true and CKA_EXTRACTABLE=false;
// only the Ed25519 public key leaves the token, as an SPKI PEM string.

import { randomBytes } from "node:crypto";

const CKM_EC_EDWARDS_KEY_PAIR_GEN = 0x1055; // PKCS#11 v3.0
const CKM_EDDSA = 0x1057; // PKCS#11 v3.0
const ED25519_OID_DER = Buffer.from("06032b6570", "hex"); // 1.3.101.112
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const GCM_TAG_BYTES = 16;

function handleKey(handle) {
  if (Buffer.isBuffer(handle)) return handle.toString("hex");
  return String(handle);
}

function parseEcPoint(attrs) {
  const raw = attrs?.[0]?.value;
  if (!Buffer.isBuffer(raw)) throw new Error("PKCS11_PUBLIC_KEY_EXPORT_FAILED");
  // SoftHSM2 returns CKA_EC_POINT as a DER OCTET STRING wrapping the 32-byte key.
  if (raw.length === 34 && raw[0] === 0x04 && raw[1] === 0x20) return raw.subarray(2);
  if (raw.length === 32) return raw;
  throw new Error("PKCS11_PUBLIC_KEY_EXPORT_FAILED");
}

function spkiPem(raw32) {
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
  const b64 = der.toString("base64").match(/.{1,64}/g) ?? [];
  return ["-----BEGIN PUBLIC KEY-----", ...b64, "-----END PUBLIC KEY-----", ""].join("\n");
}

/**
 * Create a native PKCS#11 backend over a real SoftHSM2 software token.
 *
 * @param {object} options
 * @param {object} options.pkcs11js  The native binding module (for example pkcs11js@2.1.7).
 * @param {string} options.modulePath Absolute path to libsofthsm2.so.
 * @param {string} options.pin       User PIN for the token (never logged or returned).
 * @param {string} [options.tokenLabel] Select the initialized token with this label; otherwise the first initialized token is used.
 */
export function createSoftHsmPkcs11NativeBackend({
  pkcs11js,
  modulePath,
  pin,
  tokenLabel = null,
} = {}) {
  if (!pkcs11js || typeof pkcs11js.PKCS11 !== "function") throw new Error("PKCS11_BINDING_REQUIRED");
  if (typeof modulePath !== "string" || modulePath.length === 0) throw new Error("PKCS11_MODULE_PATH_REQUIRED");
  if (typeof pin !== "string" || pin.length === 0) throw new Error("PKCS11_PIN_REQUIRED");

  const lib = new pkcs11js.PKCS11();
  let initialized = false;
  let session = null;
  let slot = null;
  let closed = false;
  let tokenInfo = null;
  let moduleInfo = null;
  const objects = new Map();
  let labelCounter = 0;

  function nextLabel(kind) {
    labelCounter += 1;
    return `coreguard-${kind}-${process.pid}-${Date.now()}-${labelCounter}`;
  }

  function destroyHandle(handle) {
    if (!session) return;
    try {
      lib.C_DestroyObject(session, handle);
    } catch {
      // Already destroyed or token reset: revocation stays fail-closed in the provider.
    }
  }

  try {
    lib.load(modulePath);
    lib.C_Initialize();
    initialized = true;
    moduleInfo = lib.C_GetInfo();
    const slots = lib.C_GetSlotList(true);
    let selected = null;
    let selectedInfo = null;
    for (const candidate of slots) {
      let info;
      try {
        info = lib.C_GetTokenInfo(candidate);
      } catch {
        continue;
      }
      const isInitialized = (info.flags & pkcs11js.CKF_TOKEN_INITIALIZED) !== 0;
      if (!isInitialized) continue;
      const label = String(info.label ?? "").trim();
      if (tokenLabel !== null && label !== tokenLabel) continue;
      selected = candidate;
      selectedInfo = info;
      break;
    }
    if (selected === null) throw new Error("PKCS11_TOKEN_NOT_FOUND");
    slot = selected;
    tokenInfo = selectedInfo;
    session = lib.C_OpenSession(slot, pkcs11js.CKF_SERIAL_SESSION | pkcs11js.CKF_RW_SESSION);
    try {
      lib.C_Login(session, pkcs11js.CKU_USER, pin);
    } catch (error) {
      if (!String(error?.message ?? "").includes("CKR_USER_ALREADY_LOGGED_IN")) throw error;
    }

    const mechanisms = new Set(lib.C_GetMechanismList(slot));
    if (!mechanisms.has(CKM_EC_EDWARDS_KEY_PAIR_GEN) || !mechanisms.has(CKM_EDDSA)) {
      throw new Error("PKCS11_EDDSA_MECHANISM_UNAVAILABLE");
    }
    if (!mechanisms.has(pkcs11js.CKM_AES_KEY_GEN) || !mechanisms.has(pkcs11js.CKM_AES_GCM)) {
      throw new Error("PKCS11_AES_GCM_MECHANISM_UNAVAILABLE");
    }
  } catch (error) {
    if (session) {
      try { lib.C_Logout(session); } catch { /* not logged in */ }
      try { lib.C_CloseSession(session); } catch { /* already closed */ }
      session = null;
    }
    if (initialized) {
      try { lib.C_Finalize(); } catch { /* ignore */ }
    }
    throw error;
  }

  const tokenLabelValue = String(tokenInfo.label ?? "").trim();
  const firmware = tokenInfo.firmwareVersion ?? {};

  function ensureOpen() {
    if (closed || !session) throw new Error("PKCS11_BACKEND_DISPOSED");
  }

  function gcmParams(iv, aad) {
    return {
      type: pkcs11js.CK_PARAMS_GCM,
      iv,
      ivBits: iv.length * 8,
      aad: Buffer.from(aad, "utf8"),
      tagBits: GCM_TAG_BYTES * 8,
    };
  }

  return {
    simulation: true,
    simulationKind: "softhsm2-software-token",
    auditLabel: "pkcs11-softHSM2-software-simulation",
    tokenLabel: tokenLabelValue,
    modulePath,
    get tokenManufacturer() { return String(tokenInfo.manufacturerID ?? "").trim(); },
    get tokenModel() { return String(tokenInfo.model ?? "").trim(); },
    get firmwareVersion() { return `${firmware.major ?? "?"}.${firmware.minor ?? "?"}`; },

    describe() {
      ensureOpen();
      const cryptoki = moduleInfo?.cryptokiVersion ?? {};
      return {
        simulation: true,
        simulationKind: "softhsm2-software-token",
        auditLabel: "pkcs11-softHSM2-software-simulation",
        modulePath,
        libraryDescription: String(moduleInfo?.libraryDescription ?? "").trim(),
        libraryVersion: `${moduleInfo?.libraryVersion?.major ?? "?"}.${moduleInfo?.libraryVersion?.minor ?? "?"}`,
        cryptokiVersion: `${cryptoki.major ?? "?"}.${cryptoki.minor ?? "?"}`,
        tokenLabel: tokenLabelValue,
        tokenManufacturerID: String(tokenInfo.manufacturerID ?? "").trim(),
        tokenModel: String(tokenInfo.model ?? "").trim(),
        tokenFirmwareVersion: `${firmware.major ?? "?"}.${firmware.minor ?? "?"}`,
        mechanisms: {
          ecEdwardsKeyPairGen: true,
          eddsa: true,
          aesKeyGen: true,
          aesGcm: true,
        },
      };
    },

    generateSigningKey() {
      ensureOpen();
      const label = nextLabel("sign");
      const publicTemplate = [
        { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_PUBLIC_KEY },
        { type: pkcs11js.CKA_TOKEN, value: true },
        { type: pkcs11js.CKA_VERIFY, value: true },
        { type: pkcs11js.CKA_LABEL, value: label },
        { type: pkcs11js.CKA_EC_PARAMS, value: ED25519_OID_DER },
      ];
      const privateTemplate = [
        { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_PRIVATE_KEY },
        { type: pkcs11js.CKA_TOKEN, value: true },
        { type: pkcs11js.CKA_PRIVATE, value: true },
        { type: pkcs11js.CKA_SIGN, value: true },
        { type: pkcs11js.CKA_SENSITIVE, value: true },
        { type: pkcs11js.CKA_EXTRACTABLE, value: false },
        { type: pkcs11js.CKA_LABEL, value: label },
      ];
      const pair = lib.C_GenerateKeyPair(
        session,
        { mechanism: CKM_EC_EDWARDS_KEY_PAIR_GEN },
        publicTemplate,
        privateTemplate,
      );
      let ecPoint;
      try {
        ecPoint = lib.C_GetAttributeValue(session, pair.publicKey, [{ type: pkcs11js.CKA_EC_POINT }]);
      } catch (error) {
        destroyHandle(pair.privateKey);
        destroyHandle(pair.publicKey);
        throw error;
      }
      const raw = parseEcPoint(ecPoint);
      objects.set(handleKey(pair.privateKey), { kind: "ED25519_PRIVATE", handle: pair.privateKey, publicHandle: pair.publicKey });
      return { handle: pair.privateKey, publicKeyPem: spkiPem(raw) };
    },

    generateEnvelopeKey() {
      ensureOpen();
      const label = nextLabel("env");
      const template = [
        { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_SECRET_KEY },
        { type: pkcs11js.CKA_KEY_TYPE, value: pkcs11js.CKK_AES },
        { type: pkcs11js.CKA_TOKEN, value: true },
        { type: pkcs11js.CKA_ENCRYPT, value: true },
        { type: pkcs11js.CKA_DECRYPT, value: true },
        { type: pkcs11js.CKA_SENSITIVE, value: true },
        { type: pkcs11js.CKA_EXTRACTABLE, value: false },
        { type: pkcs11js.CKA_VALUE_LEN, value: 32 },
        { type: pkcs11js.CKA_LABEL, value: label },
      ];
      const handle = lib.C_GenerateKey(session, { mechanism: pkcs11js.CKM_AES_KEY_GEN }, template);
      objects.set(handleKey(handle), { kind: "AES256_SECRET", handle });
      return { handle };
    },

    signEd25519(handle, data) {
      ensureOpen();
      const entry = objects.get(handleKey(handle));
      if (!entry || entry.kind !== "ED25519_PRIVATE") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const input = Buffer.isBuffer(data) ? data : Buffer.from(data);
      lib.C_SignInit(session, { mechanism: CKM_EDDSA }, entry.handle);
      return Buffer.from(lib.C_Sign(session, input, Buffer.alloc(256)));
    },

    wrapAesGcm(handle, plaintextKey, aad) {
      ensureOpen();
      const entry = objects.get(handleKey(handle));
      if (!entry || entry.kind !== "AES256_SECRET") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const iv = randomBytes(12);
      const params = gcmParams(iv, aad);
      lib.C_EncryptInit(session, { mechanism: pkcs11js.CKM_AES_GCM, parameter: params }, entry.handle);
      const out = Buffer.from(lib.C_Encrypt(session, plaintextKey, Buffer.alloc(plaintextKey.length + GCM_TAG_BYTES + 16)));
      if (out.length !== plaintextKey.length + GCM_TAG_BYTES) throw new Error("PKCS11_WRAP_LENGTH_INVALID");
      const ciphertext = out.subarray(0, out.length - GCM_TAG_BYTES);
      const tag = out.subarray(out.length - GCM_TAG_BYTES);
      return { iv: iv.toString("base64"), tag: tag.toString("base64"), ciphertext: ciphertext.toString("base64") };
    },

    unwrapAesGcm(handle, wrapped, aad) {
      ensureOpen();
      const entry = objects.get(handleKey(handle));
      if (!entry || entry.kind !== "AES256_SECRET") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const iv = Buffer.from(wrapped.iv, "base64");
      const tag = Buffer.from(wrapped.tag, "base64");
      const ciphertext = Buffer.from(wrapped.ciphertext, "base64");
      if (iv.length !== 12 || tag.length !== GCM_TAG_BYTES) throw new Error("PKCS11_WRAPPED_KEY_INVALID");
      const params = gcmParams(iv, aad);
      lib.C_DecryptInit(session, { mechanism: pkcs11js.CKM_AES_GCM, parameter: params }, entry.handle);
      const out = Buffer.from(lib.C_Decrypt(session, Buffer.concat([ciphertext, tag]), Buffer.alloc(ciphertext.length + GCM_TAG_BYTES)));
      return out.subarray(0, ciphertext.length);
    },

    destroyObject(handle) {
      if (closed || !session) return;
      const key = handleKey(handle);
      const entry = objects.get(key);
      if (entry) {
        destroyHandle(entry.handle);
        if (entry.publicHandle) destroyHandle(entry.publicHandle);
        objects.delete(key);
        return;
      }
      destroyHandle(handle);
    },

    /**
     * Evidence probe: try to read CKA_VALUE from every tracked private/secret
     * object. SoftHSM2 must reject each read with CKR_ATTRIBUTE_SENSITIVE.
     * Returns only pass/fail metadata, never key bytes.
     */
    probeNonExportable() {
      ensureOpen();
      const results = [];
      for (const entry of objects.values()) {
        let blocked = false;
        let errorCode = null;
        try {
          lib.C_GetAttributeValue(session, entry.handle, [{ type: pkcs11js.CKA_VALUE }]);
        } catch (error) {
          const message = String(error?.message ?? "");
          blocked = message.includes("CKR_ATTRIBUTE_SENSITIVE");
          errorCode = message.split(":")[0] || null;
        }
        results.push({ kind: entry.kind, exportBlocked: blocked, errorCode });
      }
      return {
        checked: results.length,
        allBlocked: results.length > 0 && results.every((r) => r.exportBlocked),
        objects: results,
      };
    },

    dispose() {
      if (closed) return;
      closed = true;
      if (session) {
        for (const entry of objects.values()) {
          destroyHandle(entry.handle);
          if (entry.publicHandle) destroyHandle(entry.publicHandle);
        }
        objects.clear();
        try { lib.C_Logout(session); } catch { /* ignore */ }
        try { lib.C_CloseSession(session); } catch { /* ignore */ }
        session = null;
      }
      if (initialized) {
        try { lib.C_Finalize(); } catch { /* ignore */ }
        initialized = false;
      }
    },
  };
}
