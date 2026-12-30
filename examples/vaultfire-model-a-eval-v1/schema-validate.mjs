// Minimal offline JSON Schema (draft 2020-12 subset) validator for the
// Model A evaluation revision v1 contract files. It supports only the
// keywords used by external-input-schema-v1.json and report-schema-v1.json:
// type, const, enum, required, properties, additionalProperties, items,
// minLength, pattern, minimum, minItems, maxItems, minProperties,
// uniqueItems, allOf, not, if/then/else.
// No network, no external dependency.

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function matchesType(v, t) {
  if (t === "null") return v === null;
  if (t === "array") return Array.isArray(v);
  if (t === "object") return v !== null && typeof v === "object" && !Array.isArray(v);
  if (t === "integer") return typeof v === "number" && Number.isInteger(v);
  if (t === "number") return typeof v === "number" && Number.isFinite(v);
  if (t === "string") return typeof v === "string";
  if (t === "boolean") return typeof v === "boolean";
  return false;
}

export function validateSchema(schema, value, path = "$") {
  const errors = [];
  const add = (p, msg) => errors.push(`${p}: ${msg}`);
  if (schema === true || schema === undefined) return errors;
  if (schema === false) { add(path, "schema is false"); return errors; }
  if (typeof schema !== "object" || schema === null) return errors;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      add(path, `expected type ${types.join("|")}`);
      return errors;
    }
  }
  if (Object.prototype.hasOwnProperty.call(schema, "const") && !deepEqual(value, schema.const)) {
    add(path, "does not equal const");
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(value, e))) {
    add(path, "not in enum");
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && [...value].length < schema.minLength) add(path, `shorter than ${schema.minLength}`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) add(path, `does not match pattern ${schema.pattern}`);
  }
  if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) {
    add(path, `less than minimum ${schema.minimum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) add(path, `fewer than ${schema.minItems} items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) add(path, `more than ${schema.maxItems} items`);
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (deepEqual(value[i], value[j])) add(`${path}[${j}]`, "duplicate item (uniqueItems)");
        }
      }
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => errors.push(...validateSchema(schema.items, item, `${path}[${i}]`)));
    }
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) add(path, `fewer than ${schema.minProperties} properties`);
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req)) add(path, `missing required property ${req}`);
      }
    }
    const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        errors.push(...validateSchema(props[k], v, `${path}.${k}`));
      } else if (schema.additionalProperties === false) {
        add(path, `unexpected property ${k}`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(...validateSchema(schema.additionalProperties, v, `${path}.${k}`));
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) errors.push(...validateSchema(sub, value, path));
  }
  if (schema.not !== undefined) {
    if (validateSchema(schema.not, value, path).length === 0) add(path, "matches forbidden 'not' schema");
  }
  if (schema.if !== undefined) {
    const cond = validateSchema(schema.if, value, path).length === 0;
    if (cond && schema.then !== undefined) errors.push(...validateSchema(schema.then, value, path));
    if (!cond && schema.else !== undefined) errors.push(...validateSchema(schema.else, value, path));
  }
  return errors;
}
