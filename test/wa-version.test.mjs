/**
 * Every socket says the WhatsApp Web version that is live now: WhatsApp closes
 * one that says a version it has retired with 405. A lookup that fails leaves
 * the version Baileys ships. No network is involved.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONNECTION_CONFIG } from "baileys";

import { socketFactory, startPairing, waVersion } from "../dist/pairing.js";
import { WhatsAppService } from "../dist/whatsapp.js";
import { fakeSocket, offlineConfig, openService, waitFor } from "./helpers.mjs";

const BUILT_IN = DEFAULT_CONNECTION_CONFIG.version;
const LIVE = [2, 3000, 1999999999];
const USER = { id: "15550100:12@s.whatsapp.net", name: "Test Account" };
const page = (revision) => new Response(`self.x=JSON.parse("{\\"client_revision\\":${revision}}")`);

function stubFetch(t, answer) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://web.whatsapp.com/sw.js");
    return answer(init);
  };
  t.after(() => (globalThis.fetch = original));
}

function stubOpen(t, sock) {
  const original = socketFactory.open;
  const opened = [];
  socketFactory.open = (options) => {
    opened.push(options);
    return sock;
  };
  t.after(() => (socketFactory.open = original));
  return opened;
}

function linkedService(t) {
  const config = offlineConfig("wazap-version-", { readOnly: false });
  const svc = openService(WhatsAppService, config);
  t.after(() => svc.stop());
  const auth = join(config.dataDir, "accounts", "default", "auth");
  mkdirSync(auth, { recursive: true });
  writeFileSync(join(auth, "creds.json"), JSON.stringify({ me: USER }));
  return svc;
}

test("the live version is the one WhatsApp serves", async (t) => {
  stubFetch(t, () => page(LIVE[2]));
  assert.deepEqual(await waVersion(), LIVE);
});

test("a lookup that fails, is refused or finds no version leaves the built-in one", async (t) => {
  const answers = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("no", { status: 403 }),
    () => new Response("nothing here"),
  ];
  stubFetch(t, () => answers.shift()());
  while (answers.length > 0) assert.deepEqual(await waVersion(), BUILT_IN);
});

test("a lookup that never answers is given up", async (t) => {
  // The timeout's own timer is unref'd; a real request would hold the loop open.
  const hold = setInterval(() => {}, 1000);
  t.after(() => clearInterval(hold));
  stubFetch(t, (init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))));
  assert.deepEqual(await waVersion(20), BUILT_IN);
});

test("the service socket says the live version", async (t) => {
  stubFetch(t, () => page(LIVE[2]));
  const opened = stubOpen(t, fakeSocket({ user: USER }));
  await linkedService(t).start();
  await waitFor(() => opened.length > 0, 5000, "the service socket");
  assert.deepEqual(opened[0].version, LIVE);
});

test("a stop during the lookup opens no service socket", async (t) => {
  let answer;
  stubFetch(t, () => new Promise((resolve) => (answer = resolve)));
  const opened = stubOpen(t, fakeSocket({ user: USER }));
  const svc = linkedService(t);
  const started = svc.start();
  await waitFor(() => answer !== undefined, 5000, "the lookup");
  await svc.stop();
  answer(page(LIVE[2]));
  await started;
  assert.equal(opened.length, 0);
});

test("the pairing socket says the live version", async (t) => {
  stubFetch(t, () => page(LIVE[2]));
  const sock = fakeSocket({ pairingCode: "ABCD1234", user: USER });
  const opened = stubOpen(t, sock);
  const started = startPairing(join(mkdtempSync(join(tmpdir(), "wazap-version-")), "auth"), "15550100", 5000);
  await waitFor(() => opened.length > 0, 5000, "the pairing socket");
  assert.deepEqual(opened[0].version, LIVE);
  sock.end();
  await assert.rejects(started);
});

test("a link that expires during the lookup opens no pairing socket", async (t) => {
  let answer;
  stubFetch(t, () => new Promise((resolve) => (answer = resolve)));
  const opened = stubOpen(t, fakeSocket({ user: USER }));
  const started = startPairing(join(mkdtempSync(join(tmpdir(), "wazap-version-")), "auth"), "15550100", 50);
  await assert.rejects(started, (err) => err.code === "TIMEOUT");
  answer(page(LIVE[2]));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(opened.length, 0);
});
