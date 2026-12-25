/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) for the VAR/1 JWKS snapshot
 * anchoring work.
 *
 * The module deliberately does not claim RFC 8785 compatibility by sorting
 * keys with a generic `stableStringify`. It implements the RFC 8785 rules that
 * matter for an independent verifier:
 *
 *   - strict JSON parsing with duplicate-key rejection;
 *   - rejection of lone UTF-16 surrogates and non-finite numbers;
 *   - UTF-16 code-unit key ordering (not locale ordering);
 *   - ECMAScript Number serialization, with `-0` serialized as `0`;
 *   - minimal JSON string escaping, with literal UTF-8 for other scalars.
 *
 * Reference: RFC 8785, §3.2.2 (serialization) and §3.2.3 (sorting).
 */
import { createHash } from "node:crypto";

export const JWKS_RAW_DOMAIN_PREFIX = "CG-VAR1:JWKS-SNAPSHOT:RAW:V1\u0000";
export const JWKS_JCS_DOMAIN_PREFIX = "CG-VAR1:JWKS-SNAPSHOT:JCS:V1\u0000";

export class JcsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "JcsError";
    this.code = code;
  }
}

function fail(code, message) {
  throw new JcsError(code, message);
}

function assertScalarString(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        fail("JCS_LONE_SURROGATE", "string contains an unpaired high surrogate");
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      fail("JCS_LONE_SURROGATE", "string contains an unpaired low surrogate");
    }
  }
}

class StrictJsonParser {
  constructor(text) {
    if (typeof text !== "string") fail("JCS_INPUT_NOT_TEXT", "JSON input must be a string");
    this.text = text;
    this.index = 0;
    this.depth = 0;
  }

  skipWhitespace() {
    while (this.index < this.text.length) {
      const code = this.text.charCodeAt(this.index);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) this.index += 1;
      else break;
    }
  }

  expect(character) {
    if (this.text[this.index] !== character) {
      fail("JCS_SYNTAX", `expected '${character}' at offset ${this.index}`);
    }
    this.index += 1;
  }

  parseString() {
    this.expect('"');
    let out = "";
    while (this.index < this.text.length) {
      const char = this.text[this.index];
      const code = this.text.charCodeAt(this.index);
      this.index += 1;
      if (char === '"') {
        assertScalarString(out);
        return out;
      }
      if (code < 0x20) fail("JCS_SYNTAX", "unescaped control character in JSON string");
      if (char !== "\\") {
        out += char;
        continue;
      }
      if (this.index >= this.text.length) fail("JCS_SYNTAX", "unterminated escape sequence");
      const escape = this.text[this.index];
      this.index += 1;
      if (escape === '"' || escape === "\\" || escape === "/") out += escape;
      else if (escape === "b") out += "\b";
      else if (escape === "f") out += "\f";
      else if (escape === "n") out += "\n";
      else if (escape === "r") out += "\r";
      else if (escape === "t") out += "\t";
      else if (escape === "u") {
        const hex = this.text.slice(this.index, this.index + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("JCS_SYNTAX", "invalid \\u escape");
        out += String.fromCharCode(Number.parseInt(hex, 16));
        this.index += 4;
      } else fail("JCS_SYNTAX", `invalid JSON escape '\\${escape}'`);
    }
    fail("JCS_SYNTAX", "unterminated JSON string");
  }

  parseNumber() {
    const rest = this.text.slice(this.index);
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest);
    if (!match) fail("JCS_SYNTAX", `invalid JSON number at offset ${this.index}`);
    const token = match[0];
    this.index += token.length;
    const next = this.text[this.index];
    if (next !== undefined && !/[\s,\]}]/.test(next)) {
      fail("JCS_SYNTAX", `invalid JSON number delimiter at offset ${this.index}`);
    }
    const number = Number(token);
    if (!Number.isFinite(number)) fail("JCS_NUMBER_NOT_FINITE", "number is not finite in IEEE-754");
    return number;
  }

  parseLiteral(word, value) {
    if (this.text.slice(this.index, this.index + word.length) !== word) {
      fail("JCS_SYNTAX", `invalid JSON literal at offset ${this.index}`);
    }
    this.index += word.length;
    return value;
  }

  parseValue() {
    this.skipWhitespace();
    if (this.depth > 512) fail("JCS_DEPTH_LIMIT", "JSON nesting is too deep");
    const char = this.text[this.index];
    if (char === undefined) fail("JCS_SYNTAX", "unexpected end of JSON");
    this.depth += 1;
    let result;
    if (char === "{") result = this.parseObject();
    else if (char === "[") result = this.parseArray();
    else if (char === '"') result = this.parseString();
    else if (char === "t") result = this.parseLiteral("true", true);
    else if (char === "f") result = this.parseLiteral("false", false);
    else if (char === "n") result = this.parseLiteral("null", null);
    else result = this.parseNumber();
    this.depth -= 1;
    return result;
  }

  parseObject() {
    this.expect("{");
    const out = {};
    const seen = new Set();
    this.skipWhitespace();
    if (this.text[this.index] === "}") {
      this.index += 1;
      return out;
    }
    for (;;) {
      this.skipWhitespace();
      if (this.text[this.index] !== '"') fail("JCS_SYNTAX", "object key must be a JSON string");
      const key = this.parseString();
      if (seen.has(key)) fail("JCS_DUPLICATE_KEY", `duplicate object key '${key}'`);
      seen.add(key);
      this.skipWhitespace();
      this.expect(":");
      const value = this.parseValue();
      Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true });
      this.skipWhitespace();
      const next = this.text[this.index];
      if (next === ",") {
        this.index += 1;
        continue;
      }
      if (next === "}") {
        this.index += 1;
        return out;
      }
      fail("JCS_SYNTAX", `expected ',' or '}' at offset ${this.index}`);
    }
  }

  parseArray() {
    this.expect("[");
    const out = [];
    this.skipWhitespace();
    if (this.text[this.index] === "]") {
      this.index += 1;
      return out;
    }
    for (;;) {
      out.push(this.parseValue());
      this.skipWhitespace();
      const next = this.text[this.index];
      if (next === ",") {
        this.index += 1;
        continue;
      }
      if (next === "]") {
        this.index += 1;
        return out;
      }
      fail("JCS_SYNTAX", `expected ',' or ']' at offset ${this.index}`);
    }
  }

  parseDocument() {
    const value = this.parseValue();
    this.skipWhitespace();
    if (this.index !== this.text.length) {
      fail("JCS_SYNTAX", `trailing content at offset ${this.index}`);
    }
    return value;
  }
}

/** Parse strict JSON. Rejects duplicate object keys, lone surrogates and non-finite numbers. */
export function parseJsonStrict(text) {
  return new StrictJsonParser(text).parseDocument();
}

function serializeString(value) {
  assertScalarString(value);
  return JSON.stringify(value);
}

function serializeNumber(value) {
  if (!Number.isFinite(value)) fail("JCS_NUMBER_NOT_FINITE", "number is not finite in IEEE-754");
  // JSON.stringify uses ECMAScript Number serialization; -0 is serialized as 0.
  return JSON.stringify(Object.is(value, -0) ? 0 : value);
}

function serializeValue(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return serializeNumber(value);
  if (typeof value === "string") return serializeString(value);
  if (Array.isArray(value)) return "[" + value.map(serializeValue).join(",") + "]";
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("JCS_UNSUPPORTED_OBJECT", "only plain objects can be canonicalized");
    }
    const keys = Object.keys(value).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    return "{" + keys.map((key) => serializeString(key) + ":" + serializeValue(value[key])).join(",") + "}";
  }
  fail("JCS_UNSUPPORTED_VALUE", `value of type ${typeof value} is not in the JSON data model`);
}

/** RFC 8785 JCS serialization of a JSON value. */
export function canonicalizeJcs(value) {
  return serializeValue(value);
}

/** Strict-parse a JSON text and return its RFC 8785 canonical UTF-8 string. */
export function canonicalizeJcsText(text) {
  return canonicalizeJcs(parseJsonStrict(text));
}

/** SHA-256 over raw bytes, returned as `sha256:<hex>`. */
export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Domain-separated SHA-256 over raw HTTP response bytes. */
export function rawJwksDigest(rawBody) {
  const bytes = Buffer.isBuffer(rawBody) || rawBody instanceof Uint8Array ? Buffer.from(rawBody) : Buffer.from(String(rawBody), "utf8");
  return "sha256:" + createHash("sha256").update(JWKS_RAW_DOMAIN_PREFIX, "utf8").update(bytes).digest("hex");
}

/** Domain-separated SHA-256 over the RFC 8785 JCS UTF-8 representation. */
export function jcsJwksDigest(rawJsonText) {
  const canonical = canonicalizeJcsText(rawJsonText);
  return "sha256:" + createHash("sha256").update(JWKS_JCS_DOMAIN_PREFIX, "utf8").update(canonical, "utf8").digest("hex");
}
