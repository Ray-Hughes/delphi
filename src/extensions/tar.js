/**
 * A small tar reader and writer, and the .tgz that wraps them.
 *
 * Reading is what the installer needs: unpack a release asset with node:zlib and
 * no npm, no tar binary, no install scripts. It understands ustar, the pax
 * extended header (long paths, big sizes) and GNU long names, which covers what
 * `npm pack` and `tar` write. It refuses what an extension has no business
 * shipping: links, devices, absolute paths and anything that climbs out of the
 * folder with "..". Everything is held in memory, which is fine for a prebuilt
 * extension and is capped so a decompression bomb cannot take the machine.
 *
 * Writing exists for the packaging script and the tests, so a fixture can be
 * built on a machine with no tar.
 */

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const BLOCK = 512;
const LIMITS = { files: 5000, bytes: 100 * 1024 * 1024 };

class TarError extends Error {
  constructor(message) { super(message); this.name = "TarError"; this.code = "BAD_PACKAGE"; }
}

const cstr = (buf, from, len) => {
  const end = buf.indexOf(0, from);
  return buf.toString("utf8", from, end >= 0 && end < from + len ? end : from + len);
};
const octal = (buf, from, len) => {
  const text = cstr(buf, from, len).trim();
  return text ? parseInt(text, 8) : 0;
};

function paxRecords(data) {
  const out = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space < 0) break;
    const len = Number(data.toString("utf8", i, space));
    if (!len) break;
    const record = data.toString("utf8", space + 1, i + len - 1);
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Parses a tar buffer into [{ path, type: "file"|"dir", data, mode }]. */
function readTar(buffer, limits = LIMITS) {
  const entries = [];
  let offset = 0;
  let total = 0;
  let longName = null;
  let pax = {};
  while (offset + BLOCK <= buffer.length) {
    const header = buffer.subarray(offset, offset + BLOCK);
    if (header.every((b) => b === 0)) break;
    let size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    let name = cstr(header, 0, 100);
    if (cstr(header, 257, 6).startsWith("ustar")) {
      const prefix = cstr(header, 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    offset += BLOCK;
    if (type === "x") { pax = { ...pax, ...paxRecords(buffer.subarray(offset, offset + size)) }; offset += Math.ceil(size / BLOCK) * BLOCK; continue; }
    if (type === "g") { offset += Math.ceil(size / BLOCK) * BLOCK; continue; }
    if (type === "L") { longName = cstr(buffer, offset, size); offset += Math.ceil(size / BLOCK) * BLOCK; continue; }
    if (pax.path) name = pax.path;
    if (longName) name = longName;
    if (pax.size) size = Number(pax.size);
    pax = {};
    longName = null;
    if (offset + size > buffer.length) throw new TarError("The package is truncated.");
    if (type === "0" || type === "\0" || type === "7") {
      total += size;
      if (total > limits.bytes) throw new TarError(`The package unpacks to more than ${limits.bytes / 1024 / 1024} MB.`);
      entries.push({ path: name, type: "file", data: buffer.subarray(offset, offset + size), mode: octal(header, 100, 8) });
    } else if (type === "5") {
      entries.push({ path: name, type: "dir", data: Buffer.alloc(0), mode: 0o755 });
    } else {
      throw new TarError(`The package contains ${type === "1" || type === "2" ? "a link" : "a special file"} (${name}), which an extension may not ship.`);
    }
    if (entries.length > limits.files) throw new TarError(`The package has more than ${limits.files} files.`);
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

/** A package path, made safe: forward slashes, no root, no "..", no NUL. Throws otherwise. */
function cleanPath(name) {
  const slashed = String(name).replace(/\\/g, "/");
  if (slashed.includes("\0") || /^([a-zA-Z]:|\/)/.test(slashed)) throw new TarError(`Unsafe path in package: ${name}`);
  const parts = slashed.split("/").filter((p) => p && p !== ".");
  if (parts.includes("..")) throw new TarError(`Unsafe path in package: ${name}`);
  return parts.join("/");
}

/**
 * Unpacks entries under dest. If every entry sits under one top folder and the
 * manifest is not at the root (npm pack puts everything under package/), that
 * folder is stripped. Returns the list of relative file paths written.
 */
function extract(entries, dest, { manifestFile = ["vesra-extension.json", "delphi-extension.json"] } = {}) { // legacy: delphi, remove in 2.2
  const names = [].concat(manifestFile);
  const items = entries.map((e) => ({ ...e, path: cleanPath(e.path) })).filter((e) => e.path);
  const hasRoot = items.some((e) => e.type === "file" && names.includes(e.path));
  const tops = new Set(items.map((e) => e.path.split("/")[0]));
  const strip = !hasRoot && tops.size === 1 && items.some((e) => names.some((n) => e.path === `${[...tops][0]}/${n}`));
  const written = [];
  const root = path.resolve(dest);
  fs.mkdirSync(root, { recursive: true });
  for (const e of items) {
    const rel = strip ? e.path.split("/").slice(1).join("/") : e.path;
    if (!rel) continue;
    const target = path.resolve(root, rel);
    if (target !== root && !target.startsWith(root + path.sep)) throw new TarError(`Unsafe path in package: ${e.path}`);
    if (e.type === "dir") { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.data);
    written.push(rel);
  }
  return written;
}

/** Gunzips then reads. A file that is not gzip is read as a plain tar. */
function readTgz(buffer, limits = LIMITS) {
  let tar = buffer;
  if (buffer.length > 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    try { tar = zlib.gunzipSync(buffer, { maxOutputLength: limits.bytes + 1024 * 1024 }); }
    catch (error) { throw new TarError(`The package is not a valid .tgz: ${error.message}`); }
  }
  return readTar(tar, limits);
}

function field(buf, value, from, len) {
  Buffer.from(value, "utf8").copy(buf, from, 0, len);
}

/** Writes a ustar archive from [{ path, data }] (data a string or Buffer). */
function writeTar(files) {
  const blocks = [];
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    if (Buffer.byteLength(f.path) > 100) throw new TarError(`Path too long for the simple writer: ${f.path}`);
    const header = Buffer.alloc(BLOCK);
    field(header, f.path, 0, 100);
    field(header, "0000644\0", 100, 8);
    field(header, "0000000\0", 108, 8);
    field(header, "0000000\0", 116, 8);
    field(header, `${data.length.toString(8).padStart(11, "0")}\0`, 124, 12);
    field(header, `${Math.floor(Date.UTC(2026, 0, 1) / 1000).toString(8).padStart(11, "0")}\0`, 136, 12);
    field(header, "        ", 148, 8);
    header[156] = 0x30;
    field(header, "ustar\0", 257, 6);
    field(header, "00", 263, 2);
    let sum = 0;
    for (const b of header) sum += b;
    field(header, `${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
    blocks.push(header, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK));
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(blocks);
}

/** A .tgz buffer from [{ path, data }]. */
const writeTgz = (files) => zlib.gzipSync(writeTar(files), { level: 9 });

/** Every file under dir as [{ path, data }] with forward slashes, sorted so the archive is reproducible. */
function collect(dir, prefix = "") {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (fs.statSync(full).isDirectory()) out.push(...collect(full, rel));
    else out.push({ path: rel, data: fs.readFileSync(full) });
  }
  return out;
}

module.exports = { TarError, readTar, readTgz, extract, writeTar, writeTgz, collect, cleanPath, LIMITS };
