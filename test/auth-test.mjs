#!/usr/bin/env node
// Relay authentication test. Starts its OWN relay (port 18767, made-up token)
// and needs no browser: plain WebSocket clients stand in for the extension.
//
// Usage: node test/auth-test.mjs
// Exit 0 = all passed, 1 = not.

import http from "node:http";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.FULLCONTROL_PORT || 18767);
const BASE = `127.0.0.1:${PORT}`;
const TOKEN = crypto.randomBytes(24).toString("hex");
const WRONG = "0".repeat(TOKEN.length);
const EXT_ORIGIN = `chrome-extension://${"abcdefghijklmnop".repeat(2)}`;

let failed = 0;
let relayLog = "";

function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`[auth-test] ${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`);
}

function get(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: pathname, headers }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
}

// Connects, sends the messages and reports what happened within `wait` ms.
function client(pathname, { origin, send = [], wait = 1000 } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${BASE}${pathname}`, origin ? { origin } : {});
    const out = { ws, received: [], closeCode: null, httpStatus: null };
    const timer = setTimeout(() => resolve(out), wait);
    const done = () => {
      clearTimeout(timer);
      resolve(out);
    };
    ws.on("open", () => send.forEach((m) => ws.send(typeof m === "string" ? m : JSON.stringify(m))));
    ws.on("message", (d) => out.received.push(d.toString()));
    ws.on("unexpected-response", (_req, res) => {
      out.httpStatus = res.statusCode;
      done();
    });
    ws.on("close", (code) => {
      out.closeCode = code;
      if (!out.httpStatus) done();
    });
    ws.on("error", () => {});
  });
}

function rawRequest(text) {
  return new Promise((resolve) => {
    const socket = net.connect(PORT, "127.0.0.1", () => socket.write(text));
    socket.on("error", () => {});
    socket.on("close", resolve);
    setTimeout(() => socket.destroy(), 200);
  });
}

const hello = (token) => ({ type: "hello", role: "extension", token, version: "test" });
const isConnected = async () => JSON.parse((await get("/health")).body).extensionConnected;
const refused = (r) => r.received.length === 0 && (r.closeCode === 4001 || r.httpStatus === 403 || r.httpStatus === 401);

const relay = spawn(process.execPath, ["server/index.js"], {
  cwd: ROOT,
  env: {
    ...process.env,
    FULLCONTROL_HOST: "127.0.0.1",
    FULLCONTROL_PORT: String(PORT),
    FULLCONTROL_TOKEN: TOKEN,
    FC_TABMETA_FILE: path.join(ROOT, "test", `.tabmeta-${PORT}.json`),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
relay.stdout.on("data", (d) => (relayLog += d));
relay.stderr.on("data", (d) => (relayLog += d));
process.on("exit", () => relay.kill("SIGKILL"));

for (let i = 0; i < 50 && !(await get("/health").catch(() => null)); i++) await sleep(100);

// --- The right token is accepted ---
const real = await client("/extension", { origin: EXT_ORIGIN, send: [hello(TOKEN), { type: "ping", t: 1 }], wait: 500 });
check("extension with the token is accepted", real.closeCode === null && real.received.some((m) => JSON.parse(m).type === "welcome"));
check("a message sent right after hello is answered", real.received.some((m) => JSON.parse(m).type === "pong"));
check("welcome doesn't contain the token", !real.received.join().includes(TOKEN));

// --- Everything else is refused, and doesn't replace the connected extension ---
const cases = {
  "no origin": { send: [hello(TOKEN)] },
  "web page origin": { origin: "https://example.com", send: [hello(TOKEN)] },
  "no token": { origin: EXT_ORIGIN, send: [{ type: "hello", role: "extension" }] },
  "empty token": { origin: EXT_ORIGIN, send: [hello("")] },
  "wrong token": { origin: EXT_ORIGIN, send: [hello(WRONG)] },
  "token of the wrong type": { origin: EXT_ORIGIN, send: [hello([TOKEN])] },
  "another message before hello": { origin: EXT_ORIGIN, send: [{ type: "ping" }, hello(TOKEN)] },
  "invalid JSON": { origin: EXT_ORIGIN, send: ["{"] },
  "silence": { origin: EXT_ORIGIN, wait: 6500 },
};
await Promise.all(
  Object.entries(cases).map(async ([name, opts]) => {
    const r = await client("/extension", { wait: 2000, ...opts });
    check(`/extension refuses: ${name}`, refused(r), JSON.stringify({ ...r, ws: undefined }));
  })
);
check("the accepted extension stays connected", real.ws.readyState === WebSocket.OPEN && (await isConnected()));

// --- Agent side ---
for (const [name, query] of [["no token", ""], ["wrong token", `?token=${WRONG}`]]) {
  check(`/agent refuses: ${name}`, refused(await client(`/agent${query}`)));
}
check("API refuses no token", (await get("/leases")).status === 401);
check("API refuses the wrong token", (await get("/leases", { authorization: `Bearer ${WRONG}` })).status === 401);
check("API accepts the token", (await get("/leases", { authorization: `Bearer ${TOKEN}` })).status === 200);

// --- Requests that can't be parsed don't stop the relay ---
const upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
await rawRequest("GET // HTTP/1.1\r\nHost: x\r\n\r\n");
await rawRequest(`GET // HTTP/1.1\r\nHost: x\r\n${upgrade}\r\n`);
check("the relay survives malformed requests", !!(await get("/health").catch(() => null)) && relay.exitCode === null);

check("the token isn't logged", !relayLog.includes(TOKEN));
console.log(failed ? `[auth-test] ${failed} FAILED` : "[auth-test] ALL PASSED");
process.exit(failed ? 1 : 0);
