/**
 * The permissions an extension can declare, and the checks the host makes.
 *
 * A permission is a string. The fixed ones are listed here with the sentence the
 * install prompt shows; `net:<host>` is open-ended and names one host (or
 * `net:github`, the configured GitHub host). Declaring is not holding: the host
 * enforces what the user granted, which is a subset of what was declared.
 */

const FIXED = {
  "tasks:read": "Read your tasks",
  "tasks:write": "Create and change your tasks",
  "projects:read": "See your projects and the folders attached to them",
  "memory:read": "Search Delphi memory",
  "memory:write": "Save to Delphi memory",
  "fs:workspace": "Create, list and remove git worktrees",
  "agent:session": "Start and resume agent sessions",
  "github:read": "Read from GitHub",
  "github:review": "Comment on and submit reviews on GitHub",
};

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/** True for a permission string the host understands. */
function isKnown(permission) {
  if (typeof permission !== "string") return false;
  if (Object.hasOwn(FIXED, permission)) return true;
  return permission.startsWith("net:") && HOST.test(permission.slice(4));
}

/** The sentence shown to the user for a permission. */
function describe(permission) {
  if (Object.hasOwn(FIXED, permission)) return FIXED[permission];
  if (permission === "net:github") return "Talk to the configured GitHub host";
  if (permission.startsWith("net:")) return `Make network requests to ${permission.slice(4)}`;
  return permission;
}

class PermissionError extends Error {
  constructor(extensionId, permission, what) {
    super(`Extension ${extensionId} is not allowed to ${what || "do that"}: it needs the ${permission} permission, which it was not granted.`);
    this.name = "PermissionError";
    this.code = "PERMISSION_DENIED";
    this.permission = permission;
  }
}

/** The granted set, as a function: allowed(permission) -> boolean. */
function grantSet(granted) {
  const set = new Set(granted || []);
  return (permission) => set.has(permission);
}

/** Permissions in `declared` that are not in `granted`. */
function missing(declared, granted) {
  const have = new Set(granted || []);
  return (declared || []).filter((p) => !have.has(p));
}

module.exports = { FIXED, isKnown, describe, PermissionError, grantSet, missing };
