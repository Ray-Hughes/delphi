// Makes every route to the network throw, and records the attempt in the file
// named by VESRA_OFFLINE_LOG. Loaded with `node --require` (or NODE_OPTIONS) so
// a child process, such as the MCP server a doctor run starts, is covered too.
// Used by tools/memory_offline_test.js; nothing in the product loads it.

const { env: getEnv } = require("../env");
const fs = require("fs");

const log = getEnv("OFFLINE_LOG");
function blocked(what) {
  return function () {
    if (log) { try { fs.appendFileSync(log, `${what}\n`); } catch {} }
    throw new Error(`network call attempted: ${what}`);
  };
}

const net = require("net");
const http = require("http");
const https = require("https");
const dns = require("dns");
const tls = require("tls");
const dgram = require("dgram");

net.Socket.prototype.connect = blocked("net.Socket.connect");
net.connect = net.createConnection = blocked("net.connect");
tls.connect = blocked("tls.connect");
dgram.createSocket = blocked("dgram.createSocket");
http.request = blocked("http.request");
http.get = blocked("http.get");
https.request = blocked("https.request");
https.get = blocked("https.get");
for (const fn of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) dns[fn] = blocked(`dns.${fn}`);
for (const fn of ["lookup", "resolve", "resolve4", "resolve6"]) dns.promises[fn] = blocked(`dns.promises.${fn}`);
globalThis.fetch = blocked("fetch");

module.exports = { blocked };
