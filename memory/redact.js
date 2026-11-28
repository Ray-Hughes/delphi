// What may be stored: secrets become placeholders, internal addresses become
// placeholders, and in the VA protected profile anything that looks like veteran
// or personal data refuses the write.
//
// Pure text in, a verdict out, no requires. A refusal carries the rule and a
// reason and never the text it matched, because the refusal is returned to an
// agent and logged, and echoing the thing would defeat refusing it.
//
// Patterns are in the spirit of the gitleaks set rather than a copy of it: the
// well-known token shapes, then a generic "name = value" catch for the rest.

const PLACEHOLDER = (rule) => `[REDACTED:${rule}]`;

const SECRET_RULES = [
  ["private_key", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["aws_access_key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["github_token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["slack_token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["api_key", /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ["bearer_token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g],
  // scheme://user:password@host. The whole string goes, host included.
  ["connection_string", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@\S+/gi],
  ["connection_string", /\b(?:password|pwd)\s*=\s*[^;\s"']+/gi],
];

// name = value where the name says it is a secret. Only the value is replaced, so
// the note still says which setting it was talking about.
const GENERIC_SECRET =
  /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|passwd|password|pwd|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(["']?)([^\s"',;]{6,})\3/gi;

const INTERNAL_TLD = "(?:va\\.gov|internal|corp|local|lan|intranet)";
const IPV4 = "(?:(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)";
const INTERNAL_RULES = [
  // A URL to an internal host, an IP, or a bare single-label name like http://jenkins/.
  ["internal_url", new RegExp(`\\bhttps?://(?:[^\\s/@]+@)?(?:${IPV4}|[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.${INTERNAL_TLD}|[a-z0-9-]+(?![a-z0-9.-]))(?::\\d+)?(?:[/?#]\\S*)?`, "gi")],
  ["internal_host", new RegExp(`\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.${INTERNAL_TLD}\\b`, "gi")],
  // "v1.2.3.4" and "version 1.2.3.4" are release numbers, not addresses.
  ["ip_address", new RegExp(`(?<!\\b(?:v|ver|version)\\.?\\s*)\\b${IPV4}\\b`, "gi")],
];

// Veteran and personal data: [rule, what to call it in a refusal, pattern].
const PII_RULES = [
  ["ssn", "a Social Security number", /\b\d{3}-\d{2}-\d{4}\b|\bssn\b\D{0,12}\d{9}\b/gi],
  ["claim_number", "a claim or file number", /\b(?:claim|c-?file|vbms|file)\s*(?:#|no\.?|number|num)?\s*[:#]?\s*\d{7,9}\b/gi],
  ["icn", "an ICN", /\b\d{10}V\d{6}\b|\bICN\b\s*[:#]?\s*\d{8,}/gi],
  ["edipi", "an EDIPI", /\bEDIPI\b\s*[:#]?\s*\d{10}\b/gi],
  ["dob", "a date of birth",
    /\b(?:dob|d\.o\.b\.|date of birth|born(?: on)?)\s*[:#-]?\s*(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|[A-Za-z]+ \d{1,2},? \d{4})/gi],
];
// A person's name next to a role word only counts when the text is also about a claim.
const NAME_NEAR_CLAIM = /\b(?:[Vv]eteran|[Cc]laimant|[Pp]atient)\s+(?:[Nn]ame\s*[:=]\s*)?[A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z]+\b/g;

function applyRules(text, rules, redactions) {
  let out = text;
  for (const rule of rules) {
    const [name, re] = rule.length === 3 ? [rule[0], rule[2]] : rule;
    let count = 0;
    out = out.replace(re, () => { count++; return PLACEHOLDER(name); });
    if (count) redactions.push({ rule: name, count });
  }
  return out;
}

function refusal(rule, label) {
  return {
    rule,
    category: "pii_phi",
    message: `Refused: this looks like veteran or personal data (${label}). Nothing was stored and the text was not echoed. ` +
      "Store only engineering knowledge such as code conventions, design decisions and how-tos; " +
      "rephrase without the sensitive detail instead of retrying.",
  };
}

/**
 * @param {string} text
 * @param {{profile: string, redaction: {level: string, internal: boolean}}} cfg an effective config (memory/config.js)
 * @returns {{text: string, redactions: {rule: string, count: number}[], blocked: null | {rule: string, category: string, message: string}}}
 */
function redact(text, cfg) {
  const redactions = [];
  const va = cfg.profile === "va_protected";
  const strict = cfg.redaction.level === "strict";

  let out = String(text);
  if (va || strict) {
    if (va) {
      for (const [rule, label, re] of PII_RULES) {
        re.lastIndex = 0;
        if (re.test(out)) return { text: "", redactions, blocked: refusal(rule, label) };
      }
      NAME_NEAR_CLAIM.lastIndex = 0;
      if (/\bclaims?\b/i.test(out) && NAME_NEAR_CLAIM.test(out)) {
        return { text: "", redactions, blocked: refusal("veteran_name", "a person's name next to claim context") };
      }
    } else {
      out = applyRules(out, PII_RULES, redactions);
      if (/\bclaims?\b/i.test(out)) {
        let n = 0;
        out = out.replace(NAME_NEAR_CLAIM, () => { n++; return PLACEHOLDER("veteran_name"); });
        if (n) redactions.push({ rule: "veteran_name", count: n });
      }
    }
  }

  out = applyRules(out, SECRET_RULES, redactions);
  let generic = 0;
  out = out.replace(GENERIC_SECRET, (whole, name, sep, quote, value) => {
    if (value.startsWith("[REDACTED")) return whole;
    generic++;
    return `${name}${sep}${quote}${PLACEHOLDER("secret")}${quote}`;
  });
  if (generic) redactions.push({ rule: "secret", count: generic });

  if (va || cfg.redaction.internal) out = applyRules(out, INTERNAL_RULES, redactions);
  return { text: out, redactions, blocked: null };
}

module.exports = { redact, PLACEHOLDER };
