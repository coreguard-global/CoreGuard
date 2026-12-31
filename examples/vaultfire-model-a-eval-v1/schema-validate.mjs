// Minimal offline JSON Schema (draft 2020-12 subset) validator for the
// Model A evaluation revision v1 contract files.
//
// Supported validation keywords: type, const, enum, required, properties,
// additionalProperties, patternProperties, propertyNames, items, contains,
// minContains, maxContains, minLength, maxLength, pattern, minimum, maximum,
// exclusiveMinimum, exclusiveMaximum, minItems, maxItems, minProperties,
// maxProperties, uniqueItems, dependentRequired, allOf, anyOf, oneOf, not,
// if/then/else.
//
// Annotation keywords ($schema, $id, title, description, default, examples,
// $comment, deprecated, readOnly, writeOnly, format, contentMediaType,
// contentEncoding and x-* extensions) are ignored, as draft 2020-12 requires.
//
// FAIL CLOSED: an unknown schema keyword (for example $ref, $defs,
// prefixItems, multipleOf or a typo) is a schema error. It is never silently
// ignored, because silently ignoring a keyword can turn an invalid instance
// into a false pass. No network, no external dependency.

const TYPES = new Set(["null", "array", "object", "integer", "number", "string", "boolean"]);

const VALIDATION_KEYWORDS = new Set([
  "type", "const", "enum", "required", "properties", "additionalProperties",
  "patternProperties", "propertyNames", "items", "contains", "minContains",
  "maxContains", "minLength", "maxLength", "pattern", "minimum", "maximum",
  "exclusiveMinimum", "exclusiveMaximum", "minItems", "maxItems",
  "minProperties", "maxProperties", "uniqueItems", "dependentRequired",
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
]);

const ANNOTATION_KEYWORDS = new Set([
  "$schema", "$id", "$comment", "title", "description", "default",
  "examples", "deprecated", "readOnly", "writeOnly", "format",
  "contentMediaType", "contentEncoding",
]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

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
  if (t === "object") return isPlainObject(v);
  if (t === "integer") return typeof v === "number" && Number.isInteger(v);
  if (t === "number") return typeof v === "number" && Number.isFinite(v);
  if (t === "string") return typeof v === "string";
  if (t === "boolean") return typeof v === "boolean";
  return false;
}

// Validate the schema document itself before using it. This rejects unknown
// keywords and malformed keyword values so a typo cannot weaken validation.
function validateSchemaShape(schema, path, errors) {
  if (schema === true || schema === false) return;
  if (!isPlainObject(schema)) {
    errors.push(`${path}: schema must be an object or boolean`);
    return;
  }
  for (const key of Object.keys(schema)) {
    if (!VALIDATION_KEYWORDS.has(key) && !ANNOTATION_KEYWORDS.has(key) && !key.startsWith("x-")) {
      errors.push(`${path}: unsupported JSON Schema keyword '${key}'`);
    }
  }
  const nonNegInt = (k) => {
    if (schema[k] !== undefined && (!Number.isInteger(schema[k]) || schema[k] < 0)) {
      errors.push(`${path}: '${k}' must be a non-negative integer`);
    }
  };
  const numberKeyword = (k) => {
    if (schema[k] !== undefined && !(typeof schema[k] === "number" && Number.isFinite(schema[k]))) {
      errors.push(`${path}: '${k}' must be a finite number`);
    }
  };
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.length === 0 || !types.every((t) => typeof t === "string" && TYPES.has(t))) {
      errors.push(`${path}: 'type' must name supported JSON types`);
    }
  }
  if (schema.enum !== undefined && !Array.isArray(schema.enum)) errors.push(`${path}: 'enum' must be an array`);
  if (schema.required !== undefined && (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === "string"))) {
    errors.push(`${path}: 'required' must be an array of strings`);
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") errors.push(`${path}: 'pattern' must be a string`);
    else {
      try { new RegExp(schema.pattern); }
      catch { errors.push(`${path}: invalid 'pattern' regular expression`); }
    }
  }
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== "boolean") errors.push(`${path}: 'uniqueItems' must be boolean`);
  for (const k of ["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"]) nonNegInt(k);
  for (const k of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) numberKeyword(k);
  for (const k of ["properties", "patternProperties"]) {
    if (schema[k] !== undefined) {
      if (!isPlainObject(schema[k])) errors.push(`${path}: '${k}' must be an object`);
      else {
        for (const [name, sub] of Object.entries(schema[k])) {
          if (k === "patternProperties") {
            try { new RegExp(name); }
            catch { errors.push(`${path}: invalid patternProperties expression '${name}'`); }
          }
          validateSchemaShape(sub, `${path}.${k}.${name}`, errors);
        }
      }
    }
  }
  for (const k of ["additionalProperties", "items", "contains", "not", "if", "then", "else", "propertyNames"]) {
    if (schema[k] !== undefined) validateSchemaShape(schema[k], `${path}.${k}`, errors);
  }
  for (const k of ["allOf", "anyOf", "oneOf"]) {
    if (schema[k] !== undefined) {
      if (!Array.isArray(schema[k]) || schema[k].length === 0) errors.push(`${path}: '${k}' must be a non-empty array`);
      else schema[k].forEach((sub, i) => validateSchemaShape(sub, `${path}.${k}[${i}]`, errors));
    }
  }
  if (schema.dependentRequired !== undefined) {
    if (!isPlainObject(schema.dependentRequired)) errors.push(`${path}: 'dependentRequired' must be an object`);
    else {
      for (const [k, list] of Object.entries(schema.dependentRequired)) {
        if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) {
          errors.push(`${path}: dependentRequired.${k} must be an array of strings`);
        }
      }
    }
  }
}

function validateNode(schema, value, path, errors) {
  const add = (p, msg) => errors.push(`${p}: ${msg}`);
  if (schema === true || schema === undefined) return;
  if (schema === false) { add(path, "schema is false"); return; }
  if (!isPlainObject(schema)) return;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      add(path, `expected type ${types.join("|")}`);
      return;
    }
  }
  if (Object.prototype.hasOwnProperty.call(schema, "const") && !deepEqual(value, schema.const)) {
    add(path, "does not equal const");
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(value, e))) {
    add(path, "not in enum");
  }
  if (typeof value === "string") {
    const length = [...value].length;
    if (typeof schema.minLength === "number" && length < schema.minLength) add(path, `shorter than ${schema.minLength}`);
    if (typeof schema.maxLength === "number" && length > schema.maxLength) add(path, `longer than ${schema.maxLength}`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) add(path, `does not match pattern ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) add(path, `less than minimum ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) add(path, `greater than maximum ${schema.maximum}`);
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) add(path, `not greater than exclusiveMinimum ${schema.exclusiveMinimum}`);
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) add(path, `not less than exclusiveMaximum ${schema.exclusiveMaximum}`);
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
      value.forEach((item, i) => validateNode(schema.items, item, `${path}[${i}]`, errors));
    }
    if (schema.contains !== undefined) {
      let matched = 0;
      value.forEach((item, i) => {
        const probe = [];
        validateNode(schema.contains, item, `${path}[${i}]`, probe);
        if (probe.length === 0) matched += 1;
      });
      const minContains = typeof schema.minContains === "number" ? schema.minContains : 1;
      if (matched < minContains) add(path, `contains matched ${matched} items, fewer than minContains ${minContains}`);
      if (typeof schema.maxContains === "number" && matched > schema.maxContains) add(path, `contains matched ${matched} items, more than maxContains ${schema.maxContains}`);
    }
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) add(path, `fewer than ${schema.minProperties} properties`);
    if (typeof schema.maxProperties === "number" && keys.length > schema.maxProperties) add(path, `more than ${schema.maxProperties} properties`);
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req)) add(path, `missing required property ${req}`);
      }
    }
    if (isPlainObject(schema.dependentRequired)) {
      for (const [key, requiredKeys] of Object.entries(schema.dependentRequired)) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          for (const req of requiredKeys) {
            if (!Object.prototype.hasOwnProperty.call(value, req)) add(path, `property ${key} requires ${req}`);
          }
        }
      }
    }
    if (schema.propertyNames !== undefined) {
      for (const k of keys) {
        const probe = [];
        validateNode(schema.propertyNames, k, `${path}.${k}`, probe);
        if (probe.length > 0) add(path, `property name ${k} does not match propertyNames`);
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    const patterns = isPlainObject(schema.patternProperties) ? Object.entries(schema.patternProperties) : [];
    for (const [k, v] of Object.entries(value)) {
      const inProps = Object.prototype.hasOwnProperty.call(props, k);
      if (inProps) validateNode(props[k], v, `${path}.${k}`, errors);
      let matchedPattern = false;
      for (const [pattern, sub] of patterns) {
        if (new RegExp(pattern).test(k)) {
          matchedPattern = true;
          validateNode(sub, v, `${path}.${k}`, errors);
        }
      }
      if (!inProps && !matchedPattern) {
        if (schema.additionalProperties === false) add(path, `unexpected property ${k}`);
        else if (isPlainObject(schema.additionalProperties)) validateNode(schema.additionalProperties, v, `${path}.${k}`, errors);
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) validateNode(sub, value, path, errors);
  }
  if (Array.isArray(schema.anyOf)) {
    const passes = schema.anyOf.filter((sub) => {
      const probe = [];
      validateNode(sub, value, path, probe);
      return probe.length === 0;
    }).length;
    if (passes === 0) add(path, "does not match anyOf schema");
  }
  if (Array.isArray(schema.oneOf)) {
    const passes = schema.oneOf.filter((sub) => {
      const probe = [];
      validateNode(sub, value, path, probe);
      return probe.length === 0;
    }).length;
    if (passes !== 1) add(path, `must match exactly one oneOf schema (matched ${passes})`);
  }
  if (schema.not !== undefined) {
    const probe = [];
    validateNode(schema.not, value, path, probe);
    if (probe.length === 0) add(path, "matches forbidden 'not' schema");
  }
  if (schema.if !== undefined) {
    const probe = [];
    validateNode(schema.if, value, path, probe);
    const cond = probe.length === 0;
    if (cond && schema.then !== undefined) validateNode(schema.then, value, path, errors);
    if (!cond && schema.else !== undefined) validateNode(schema.else, value, path, errors);
  }
}

export function validateSchema(schema, value, path = "$") {
  const errors = [];
  validateSchemaShape(schema, path, errors);
  if (errors.length > 0) return errors;
  validateNode(schema, value, path, errors);
  return errors;
}
