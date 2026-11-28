// Turning a file into memory text with no model: what Delphi can read itself.
//
//   text   decoded as UTF-8, kept as it is
//   code   a summary of its symbols with the file path (the source stays in the blob)
//   pdf    the text of a text-based PDF, read by the small extractor below
//   image, audio   nothing to read without a model; a placeholder, and the caller
//          queues a describe_image / transcribe_audio curation job
//
// A PDF this extractor cannot read (scanned, encrypted, fonts it has no map for)
// is not an error: it becomes a placeholder plus an extract_pdf_text job, so an
// agent that can read it still gets the chance.
//
// Image similarity search is a possible later add: an image embedder would take the
// blob's bytes and return a vector, `{name, dims, embedImage(Buffer) -> Promise<Float32Array>}`,
// stored beside the text vector. Nothing implements or calls it today.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;
const MAX_SYMBOLS = 400;

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|svg)$/i;
const AUDIO = /\.(wav|mp3|m4a|ogg|oga|flac|aac|opus|wma|amr)$/i;
const PDF = /\.pdf$/i;

class ExtractError extends Error {}

// --- PDF -------------------------------------------------------------------------------

function unescapeLiteral(src) {
  const bytes = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c !== "\\") { bytes.push(src.charCodeAt(i) & 0xff); continue; }
    const n = src[++i];
    if (n === undefined) break;
    const map = { n: 10, r: 13, t: 9, b: 8, f: 12, "(": 40, ")": 41, "\\": 92 };
    if (n in map) bytes.push(map[n]);
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(src[i + 1] || "")) oct += src[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
    } else if (n === "\r") { if (src[i + 1] === "\n") i++; }
    else if (n !== "\n") bytes.push(n.charCodeAt(0) & 0xff);
  }
  return bytes;
}

function decodeBytes(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2));
    if (swapped.length % 2) return "";
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  return buf.toString("latin1");
}

/** Tokens of one content stream: strings, arrays, numbers, operators. */
function* tokens(s) {
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "%") { while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++; continue; }
    if (c === "(") {
      let depth = 1;
      let j = i + 1;
      while (j < s.length && depth) {
        if (s[j] === "\\") j++;
        else if (s[j] === "(") depth++;
        else if (s[j] === ")") depth--;
        j++;
      }
      yield { t: "str", v: decodeBytes(unescapeLiteral(s.slice(i + 1, j - 1))) };
      i = j;
    } else if (c === "<" && s[i + 1] !== "<") {
      const end = s.indexOf(">", i);
      if (end < 0) return;
      const hex = s.slice(i + 1, end).replace(/\s+/g, "");
      const bytes = [];
      for (let k = 0; k < hex.length; k += 2) bytes.push(parseInt(hex.slice(k, k + 2).padEnd(2, "0"), 16) & 0xff);
      yield { t: "str", v: decodeBytes(bytes) };
      i = end + 1;
    } else if (c === "[" || c === "]") { yield { t: c }; i++; }
    else if (c === "<" || c === ">") { i += s[i + 1] === c ? 2 : 1; }
    else if (c === "/") { let j = i + 1; while (j < s.length && !/[\s/\[\]()<>%]/.test(s[j])) j++; yield { t: "name", v: s.slice(i + 1, j) }; i = j; }
    else {
      let j = i;
      while (j < s.length && !/[\s/\[\]()<>%]/.test(s[j])) j++;
      if (j === i) { i++; continue; }
      const word = s.slice(i, j);
      yield /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) ? { t: "num", v: parseFloat(word) } : { t: "op", v: word };
      i = j;
    }
  }
}

/** The text a content stream shows, with line breaks where the page moves down. */
function showText(stream) {
  let out = "";
  let operands = [];
  let array = null;
  let lastY = null;
  for (const tok of tokens(stream)) {
    if (tok.t === "[") { array = []; continue; }
    if (tok.t === "]") { if (array) operands.push({ t: "arr", v: array }); array = null; continue; }
    if (array) { array.push(tok); continue; }
    if (tok.t !== "op") { operands.push(tok); continue; }
    const op = tok.v;
    const last = operands[operands.length - 1];
    if (op === "Tj" && last && last.t === "str") out += last.v;
    else if (op === "TJ" && last && last.t === "arr") {
      for (const part of last.v) {
        if (part.t === "str") out += part.v;
        else if (part.t === "num" && part.v < -250) out += " ";
      }
    } else if ((op === "'" || op === '"') && last && last.t === "str") out += `\n${last.v}`;
    else if (op === "T*") out += "\n";
    else if (op === "Td" || op === "TD") {
      const [tx, ty] = operands.slice(-2).map((o) => o.v);
      out += Math.abs(ty) > 0.1 ? "\n" : tx > 0 ? " " : "";
    } else if (op === "Tm") {
      const y = operands.length >= 2 ? operands[operands.length - 1].v : null;
      if (lastY !== null && y !== lastY) out += "\n";
      lastY = y;
    } else if (op === "ET") out += "\n";
    operands = [];
  }
  return out;
}

function pdfStreams(s) {
  const out = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(s))) {
    if (s.slice(Math.max(0, m.index - 3), m.index) === "end") continue;
    const start = m.index + m[0].length;
    const end = s.indexOf("endstream", start);
    if (end < 0) break;
    const objAt = s.lastIndexOf("obj", m.index);
    const dict = s.slice(Math.max(0, objAt), m.index);
    out.push({ dict, data: s.slice(start, end).replace(/\r?\n$/, "") });
    re.lastIndex = end;
  }
  return out;
}

function pdfText(buffer) {
  const s = buffer.toString("latin1");
  if (!s.startsWith("%PDF")) throw new ExtractError("not a PDF");
  if (/\/Encrypt\b/.test(s)) throw new ExtractError("the PDF is encrypted");
  const parts = [];
  for (const { dict, data } of pdfStreams(s)) {
    if (/\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/FontFile|\/Length1\b|\/XRef\b|\/ObjStm\b/.test(dict)) continue;
    let body = Buffer.from(data, "latin1");
    const filters = (dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/) || [null, ""])[1];
    if (filters) {
      if (!/FlateDecode|\/Fl\b/.test(filters) || /DCTDecode|LZWDecode|ASCII85Decode|ASCIIHexDecode|CCITTFax|JBIG2|JPX/.test(filters)) continue;
      try { body = zlib.inflateSync(body); }
      catch { try { body = zlib.inflateSync(body, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { continue; } }
    }
    const text = body.toString("latin1");
    if (!/\bBT\b/.test(text)) continue;
    const pieces = [];
    for (const block of text.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) pieces.push(showText(`${block[1]} ET`));
    if (pieces.length) parts.push(pieces.join("\n"));
  }
  const text = parts.join("\n\n").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const readable = (text.match(/[\p{L}\p{N}]/gu) || []).length;
  // Text set in fonts with no usable map comes out as noise; better to ask an agent than to store it.
  if (readable < 12 || readable / text.replace(/\s/g, "").length < 0.6) throw new ExtractError("no readable text in the PDF (scanned, or fonts this reader cannot map)");
  return text;
}

// --- Code ------------------------------------------------------------------------------

const LANG = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "typescript",
  py: "python", cs: "c#", java: "java", go: "go", rs: "rust", rb: "ruby", php: "php",
  c: "c", h: "c", cpp: "c++", hpp: "c++", sql: "sql", sh: "shell", ps1: "powershell",
};
const MOD = "(?:public|private|protected|internal|static|async|virtual|override|abstract|sealed|final|export|default|extern|unsafe|partial)";
const NAME = "([A-Za-z_$][\\w$]*)";
const RULES = {
  javascript: [
    ["function", new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${NAME}`)],
    ["class", new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?class\\s+${NAME}`)],
    ["function", new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${NAME}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|${NAME}\\s*=>)`)],
    ["interface", new RegExp(`^\\s*(?:export\\s+)?interface\\s+${NAME}`)],
    ["type", new RegExp(`^\\s*(?:export\\s+)?type\\s+${NAME}\\s*(?:<[^>]*>)?\\s*=`)],
    ["enum", new RegExp(`^\\s*(?:export\\s+)?(?:const\\s+)?enum\\s+${NAME}`)],
  ],
  python: [["function", new RegExp(`^\\s*(?:async\\s+)?def\\s+${NAME}`)], ["class", new RegExp(`^\\s*class\\s+${NAME}`)]],
  "c#": [
    ["type", new RegExp(`^\\s*(?:${MOD}\\s+)*(?:class|interface|struct|enum|record)\\s+${NAME}`)],
    ["method", new RegExp(`^\\s*(?:${MOD}\\s+)+[\\w<>\\[\\],.?]+\\s+${NAME}\\s*\\(`)],
  ],
  java: [
    ["type", new RegExp(`^\\s*(?:${MOD}\\s+)*(?:class|interface|enum|record)\\s+${NAME}`)],
    ["method", new RegExp(`^\\s*(?:${MOD}\\s+)+[\\w<>\\[\\],.?]+\\s+${NAME}\\s*\\(`)],
  ],
  go: [
    ["function", new RegExp(`^func\\s+(?:\\([^)]*\\)\\s*)?${NAME}`)],
    ["type", new RegExp(`^type\\s+${NAME}\\s+(?:struct|interface)`)],
  ],
  rust: [
    ["function", new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:unsafe\\s+)?fn\\s+${NAME}`)],
    ["type", new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:struct|enum|trait)\\s+${NAME}`)],
  ],
  ruby: [["function", new RegExp(`^\\s*def\\s+(?:self\\.)?([\\w?!]+)`)], ["class", new RegExp(`^\\s*(?:class|module)\\s+${NAME}`)]],
  php: [["function", new RegExp(`^\\s*(?:${MOD}\\s+)*function\\s+&?${NAME}`)], ["class", new RegExp(`^\\s*(?:abstract\\s+|final\\s+)?(?:class|interface|trait)\\s+${NAME}`)]],
  c: [["function", new RegExp(`^[A-Za-z_][\\w\\s*]*?[\\s*]${NAME}\\s*\\([^;]*$`)], ["type", new RegExp(`^\\s*(?:typedef\\s+)?(?:struct|enum|union)\\s+${NAME}`)]],
  sql: [["object", new RegExp(`^\\s*create\\s+(?:or\\s+replace\\s+)?(?:unique\\s+)?(table|view|function|procedure|index|trigger)\\s+(?:if\\s+not\\s+exists\\s+)?([\\w.\\[\\]"]+)`, "i")]],
  shell: [["function", new RegExp(`^\\s*(?:function\\s+)?${NAME}\\s*\\(\\)\\s*\\{?`)], ["function", new RegExp(`^\\s*function\\s+${NAME}`)]],
  powershell: [["function", new RegExp(`^\\s*function\\s+([\\w-]+)`, "i")]],
};
RULES["c++"] = RULES.c;
const NOT_NAMES = new Set(["if", "for", "while", "switch", "return", "catch", "else", "sizeof", "using"]);

function codeSymbols(source, language) {
  const rules = RULES[language] || [];
  const seen = new Set();
  const out = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (out.length >= MAX_SYMBOLS || line.length > 400) return;
    for (const [kind, re] of rules) {
      const m = re.exec(line);
      if (!m) continue;
      const name = language === "sql" ? m[2] : m[1];
      if (!name || NOT_NAMES.has(name)) continue;
      const label = language === "sql" ? m[1].toLowerCase() : kind;
      const key = `${label}\0${name}`;
      if (!seen.has(key)) { seen.add(key); out.push({ kind: label, name, line: i + 1 }); }
      break;
    }
  });
  return out;
}

function leadingComment(source) {
  const m = source.match(/^(?:#!.*\n)?\s*((?:\/\/[^\n]*\n?|#[^\n]*\n?|--[^\n]*\n?)+|\/\*[\s\S]*?\*\/|"""[\s\S]*?""")/);
  if (!m) return "";
  return m[1].replace(/^\s*(?:\/\/+|#+|--|\/\*+|\*\/|\*|""")\s?/gm, "").replace(/\*\/\s*$/, "").trim().slice(0, 400);
}

function codeSummary(source, label, language) {
  const symbols = codeSymbols(source, language);
  const lines = [`Code file ${label} (${language}), ${symbols.length} symbol${symbols.length === 1 ? "" : "s"} found.`];
  const header = leadingComment(source);
  if (header) lines.push(`Purpose, from its header comment: ${header.replace(/\s+/g, " ")}`);
  if (symbols.length) {
    lines.push("Symbols:");
    for (const s of symbols) lines.push(`- ${s.kind} ${s.name} (${label}:${s.line})`);
  }
  return { text: lines.join("\n"), symbols };
}

// --- Entry -----------------------------------------------------------------------------

const human = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const shaOf = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

/**
 * Reads a file the way the memory bank wants it.
 * @param {string} file absolute path
 * @param {{label?: string}} [options] label is how the file is named inside the memory text
 * @returns {{modality: string, text: string, bytes: Buffer|null, job: null|{kind: string, input: object}, symbols: object[], anchor: boolean, note: string|null}}
 *   bytes is set when the original should be kept as a blob; job when an agent has to finish the work.
 */
function extractFile(file, { label } = {}) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error("file must be a regular file");
  const name = label || path.basename(file);
  const base = path.basename(file);
  const media = IMAGE.test(file) ? "image" : AUDIO.test(file) ? "audio" : PDF.test(file) ? "pdf" : null;
  if (st.size > (media ? MAX_MEDIA_BYTES : MAX_TEXT_BYTES)) {
    throw new Error(`file must be under ${media ? "50 MB" : "1 MB"} (this one is ${human(st.size)})`);
  }
  const bytes = fs.readFileSync(file);
  const short = shaOf(bytes).slice(0, 8);

  if (media === "image" || media === "audio") {
    const kind = media === "image" ? "describe_image" : "transcribe_audio";
    const pending = media === "image" ? "Description" : "Transcript";
    return {
      modality: media,
      text: `${media === "image" ? "Image" : "Audio"} file "${base}" (${human(st.size)}, sha ${short}). ${pending} pending: an agent will add it.`,
      bytes, symbols: [], anchor: false, note: null,
      job: { kind, input: { file_name: base, media, bytes: st.size } },
    };
  }
  if (media === "pdf") {
    try {
      const text = pdfText(bytes);
      return { modality: "pdf", text: `PDF "${base}" (sha ${short}):\n${text}`, bytes, symbols: [], anchor: false, note: null, job: null };
    } catch (error) {
      if (!(error instanceof ExtractError)) throw error;
      return {
        modality: "pdf",
        text: `PDF file "${base}" (${human(st.size)}, sha ${short}). Text pending: Delphi could not read it (${error.message}); an agent will add it.`,
        bytes, symbols: [], anchor: false, note: error.message,
        job: { kind: "extract_pdf_text", input: { file_name: base, media: "pdf", bytes: st.size, reason: error.message } },
      };
    }
  }
  if (bytes.includes(0)) throw new Error("this file type is not supported: it is binary and is not an image, audio file or PDF");
  const source = bytes.toString("utf8");
  const ext = path.extname(file).slice(1).toLowerCase();
  const language = LANG[ext];
  if (language) {
    const { text, symbols } = codeSummary(source, name, language);
    return { modality: "code", text, bytes, symbols, anchor: true, note: null, job: null };
  }
  return { modality: "text", text: source, bytes: null, symbols: [], anchor: false, note: null, job: null };
}

module.exports = { extractFile, pdfText, codeSymbols, ExtractError, MAX_TEXT_BYTES, MAX_MEDIA_BYTES };
