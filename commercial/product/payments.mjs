/**
 * CoreGuard Agent Guard — crypto payment rails (CG-PAY/1).
 *
 * These are PUBLIC receive addresses published by the owner so customers can
 * pay in crypto. They are not secrets. This module is data + format checks;
 * it never contacts a chain, never holds keys, and never auto-confirms a
 * payment. On-chain confirmation is an owner-attested step recorded in the
 * order ledger after the payment is checked on a block explorer.
 */

export const PAYMENTS_VERSION = "CG-PAY/1";

export const PAYMENT_RAILS = Object.freeze([
  {
    key: "ethereum",
    name: "Ethereum (ETH)",
    network: "Ethereum Mainnet",
    kind: "evm",
    address: "0xc2b4a5ddc9a8f09d77cb5903f1721c282fa16044",
    memoSupport: "tx data / email reference",
  },
  {
    key: "bsc",
    name: "BNB Smart Chain (BNB)",
    network: "BNB Smart Chain (BEP-20)",
    kind: "evm",
    address: "0xc2b4a5ddc9a8f09d77cb5903f1721c282fa16044",
    memoSupport: "tx data / email reference",
  },
  {
    key: "stellar",
    name: "Stellar (XLM)",
    network: "Stellar Mainnet",
    kind: "stellar",
    address: "GD6BECJL7BF6IAO6LW3WN7ZWYH6SLB3WMWNDUI5Q33VKFRTJN456KQEW",
    memoSupport: "memo text (payment reference)",
  },
  {
    key: "tron",
    name: "Tron (TRX / USDT-TRC20)",
    network: "Tron Mainnet",
    kind: "tron",
    address: "TD1oCPcTq7hncJeL8kEUqU1wDv9ewvdom9",
    memoSupport: "memo text / email reference",
  },
  {
    key: "bitcoin",
    name: "Bitcoin (BTC)",
    network: "Bitcoin Mainnet",
    kind: "btc",
    address: "bc1q9ykx39rt4kca8y8jutfqwq87paewtf0trfjwlr",
    memoSupport: "email reference (no memo field)",
  },
  {
    key: "solana",
    name: "Solana (SOL / USDC-SPL)",
    network: "Solana Mainnet",
    kind: "solana",
    address: "DByLw3ePMhryfDUagDW55QiPEafXgo3NCJSwCYMiLBAZ",
    memoSupport: "memo text / email reference",
  },
  {
    key: "pi",
    name: "Pi Network (PI)",
    network: "Pi Network Mainnet",
    kind: "stellar",
    address: "GD7E5RVJXFAWGBN6Y2VZCSBI5KK5TBA5HJ3PHZBN4TBQJNU6WY5V3PJ6",
    memoSupport: "memo text (payment reference)",
  },
]);

const ADDRESS_PATTERNS = {
  evm: /^0x[0-9a-fA-F]{40}$/,
  stellar: /^G[A-Z2-7]{55}$/,
  tron: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  btc: /^bc1[02-9ac-hj-np-z]{11,71}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
};

/** Lookup by key; unknown key → null (fail-closed). */
export function railFor(key) {
  const k = String(key ?? "").trim().toLowerCase();
  return PAYMENT_RAILS.find((r) => r.key === k) ?? null;
}

/** Format-only validation. Never proves ownership or on-chain state. */
export function isWellFormedAddress(rail) {
  const pattern = rail && ADDRESS_PATTERNS[rail.kind];
  return Boolean(pattern && pattern.test(String(rail.address ?? "")));
}

export function listRails() {
  return PAYMENT_RAILS.map((r) => ({ ...r }));
}

export function selfCheckRails() {
  return PAYMENT_RAILS.every((r) => isWellFormedAddress(r));
}
