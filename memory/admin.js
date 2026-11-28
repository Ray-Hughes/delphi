// Changing the profile or the redaction level. Command line only.
//
// Nothing in the memory API (memory/bank.js, and the MCP tools built on it) may
// require this file: an agent that can reach it can switch the protections off.
// A typed confirmation is required on top, so a script cannot do it by accident
// either. delphi.toml is rewritten whole, which drops its comments.

const fs = require("fs");
const path = require("path");
const config = require("./config");

function readRaw(dir) {
  const file = path.join(dir, config.CONFIG_FILE);
  return { file, raw: fs.existsSync(file) ? config.parseToml(fs.readFileSync(file, "utf8")) : {} };
}

function write(file, raw) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, config.stringifyToml(raw));
}

const phrase = (what, value) => `change ${what} to ${value}`;

function setProfile(dir, profile, { confirmation } = {}) {
  if (!config.PROFILES.includes(profile)) throw new Error(`profile must be one of ${config.PROFILES.join(", ")}`);
  if (confirmation !== phrase("profile", profile)) {
    throw new Error(`type the confirmation exactly: ${phrase("profile", profile)}`);
  }
  const { file, raw } = readRaw(dir);
  raw.profile = profile;
  write(file, raw);
  return { profile };
}

function setRedactionLevel(dir, level, { confirmation } = {}) {
  if (!config.REDACTION_LEVELS.includes(level)) throw new Error(`level must be one of ${config.REDACTION_LEVELS.join(", ")}`);
  const { file, raw } = readRaw(dir);
  const profile = config.effective(raw).profile;
  if (profile === "va_protected" && level !== "strict") {
    throw new Error("the VA protected profile locks redaction at strict; change the profile first");
  }
  if (confirmation !== phrase("redaction", level)) throw new Error(`type the confirmation exactly: ${phrase("redaction", level)}`);
  raw.redaction = { ...(raw.redaction || {}), level };
  write(file, raw);
  return { level };
}

module.exports = { setProfile, setRedactionLevel, phrase };
