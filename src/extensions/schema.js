/**
 * A validator for the part of JSON Schema that agent output needs, and a reader
 * that finds the JSON in what an agent said.
 *
 * Not a general implementation: type, enum, const, properties, required,
 * additionalProperties, items, length and range limits, pattern, allOf, anyOf
 * and oneOf. A keyword it does not know is ignored, so a schema written for a
 * fuller validator still works, only less strictly.
 */

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

const matches = (type, value) => (type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" && Number.isFinite(value) : typeOf(value) === type);

/** The problems with `value` against `schema`, as short sentences. Empty means it fits. */
function validate(value, schema, at = "$", errors = []) {
  if (!schema || typeof schema !== "object" || errors.length >= 20) return errors;
  const say = (message) => { if (errors.length < 20) errors.push(`${at}: ${message}`); };

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matches(t, value))) { say(`expected ${types.join(" or ")}, got ${typeOf(value)}`); return errors; }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) say(`must be one of ${JSON.stringify(schema.enum)}`);
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) say(`must be ${JSON.stringify(schema.const)}`);

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) say(`shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) say(`longer than ${schema.maxLength}`);
    if (typeof schema.pattern === "string") { try { if (!new RegExp(schema.pattern).test(value)) say(`does not match ${schema.pattern}`); } catch { /* a bad pattern is the schema's problem */ } }
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) say(`below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) say(`above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) say(`fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) say(`more than ${schema.maxItems} items`);
    if (schema.items && typeof schema.items === "object") value.forEach((v, i) => validate(v, schema.items, `${at}[${i}]`, errors));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) say(`missing ${key}`);
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) if (Object.hasOwn(value, key)) validate(value[key], sub, `${at}.${key}`, errors);
    if (schema.additionalProperties !== undefined) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(props, key)) continue;
        if (schema.additionalProperties === false) say(`unexpected ${key}`);
        else if (typeof schema.additionalProperties === "object") validate(value[key], schema.additionalProperties, `${at}.${key}`, errors);
      }
    }
  }
  for (const sub of schema.allOf || []) validate(value, sub, at, errors);
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((s) => validate(value, s, at, []).length === 0)) say("matches none of the allowed shapes");
  if (Array.isArray(schema.oneOf) && schema.oneOf.filter((s) => validate(value, s, at, []).length === 0).length !== 1) say("must match exactly one of the allowed shapes");
  return errors;
}

/** The end of the JSON value that starts at `start`, honouring strings, or -1. */
function balancedEnd(text, start) {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0, inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i;
  }
  return -1;
}

/**
 * The JSON an agent put in its reply: the whole reply, a fenced block, or the first
 * object or array that parses. Returns { found, value } so a reply of `null` counts.
 */
function extractJson(text) {
  const source = String(text || "").trim();
  const tryParse = (s) => { try { return { found: true, value: JSON.parse(s) }; } catch { return null; } };
  const whole = tryParse(source);
  if (whole) return whole;
  for (const m of source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const fenced = tryParse(m[1].trim());
    if (fenced) return fenced;
  }
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== "{" && source[i] !== "[") continue;
    const end = balancedEnd(source, i);
    if (end < 0) continue;
    const found = tryParse(source.slice(i, end + 1));
    if (found) return found;
  }
  return { found: false, value: undefined };
}

module.exports = { validate, extractJson };
