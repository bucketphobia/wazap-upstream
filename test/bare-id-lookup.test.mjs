/**
 * A message found by its bare stanza id (`3EB00005`, no chat, no direction):
 * the id an archive or another tool keeps for a message. One stored message
 * with that key id answers; two chats holding the same key id answer as not
 * found; an id with `_`, `@` or a space takes the old path; the read rules
 * (expiry, tombstones) hold as for a full sid. Migration 12 adds the index the
 * lookup reads.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";

import { WhatsAppService } from "../dist/whatsapp.js";
import { AccountDb, SCHEMA_VERSION } from "../dist/db/index.js";
import { MIGRATIONS } from "../dist/db/schema.js";
import { sqlite } from "../dist/db/sqlite.js";
import { resolveMessageId } from "../dist/message-ref.js";
import { connectedService, schemaCheckedTools, textError } from "./helpers.mjs";
import { GROUP, ME, PEER, T0, openTemp, sid, tempDir, textMessage } from "./db-fixtures.mjs";

test("a bare key id finds the one stored message, in the shape a full sid gives", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "3EB00005", T0, "salut"));
  db.messages.upsert(textMessage(PEER, "OTHER1", T0 + 1000, "altceva"));
  const bare = db.identity.findMessage("3EB00005");
  const full = db.identity.findMessage(sid(false, PEER, "3EB00005"));
  assert.ok(bare !== null);
  assert.deepEqual(bare, full);
  assert.equal(bare.sid, sid(false, PEER, "3EB00005"));
  assert.equal(db.messages.get("3EB00005")?.sid, sid(false, PEER, "3EB00005"));
  db.close();
});

test("a bare key id finds my own message as well", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "MINE01", T0, "eu", { fromMe: true }));
  assert.equal(db.identity.findMessage("MINE01")?.sid, sid(true, PEER, "MINE01"));
  db.close();
});

test("a bare key id held by two chats is not found, and the full sids still are", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "DUP001", T0, "unu"));
  db.messages.upsert(textMessage(GROUP, "DUP001", T0 + 1000, "doi"));
  assert.equal(db.identity.findMessage("DUP001"), null);
  assert.equal(db.messages.get("DUP001"), null);
  assert.ok(db.identity.findMessage(`${PEER}_DUP001`) !== null);
  assert.ok(db.identity.findMessage(sid(false, GROUP, "DUP001")) !== null);
  db.close();
});

test("a delete by an ambiguous bare key id tombstones nothing; a unique one tombstones only its message", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "DUP002", T0, "unu"));
  db.messages.upsert(textMessage(GROUP, "DUP002", T0 + 1000, "doi"));
  db.messages.upsert(textMessage(PEER, "ONLY01", T0 + 2000, "trei"));
  assert.throws(() => db.messages.delete("DUP002"), { code: "INVALID_INPUT" });
  assert.ok(db.messages.get(sid(false, PEER, "DUP002")) !== null);
  assert.ok(db.messages.get(sid(false, GROUP, "DUP002")) !== null);
  assert.equal(db.messages.delete("ONLY01").outcome, "deleted");
  assert.equal(db.messages.get(sid(false, PEER, "ONLY01")), null);
  assert.ok(db.messages.get(sid(false, PEER, "DUP002")) !== null);
  db.close();
});

test("a bare key id held by my message and theirs in one chat is not found either", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "BOTH01", T0, "unu"));
  db.messages.upsert(textMessage(PEER, "BOTH01", T0 + 1000, "doi", { fromMe: true }));
  assert.equal(db.identity.findMessage("BOTH01"), null);
  db.close();
});

test("an id with _, @ or a space takes the old path: it never matches by key id", () => {
  const { db } = openTemp();
  db.messages.upsert(textMessage(PEER, "ABC123", T0, "salut"));
  for (const odd of ["x_ABC123", "ABC123@x", "ABC 123", " ABC123", "ABC123 ", "ABC123\n", `${PEER}_ABC123x`, "nobody@s.whatsapp.net_ABC123"]) {
    assert.equal(db.identity.findMessage(odd), null, JSON.stringify(odd));
  }
  assert.ok(db.identity.findMessage(`${PEER}_ABC123`) !== null, "the chat form still works");
  assert.ok(db.identity.findMessage(sid(false, PEER, "ABC123")) !== null, "the full sid still works");
  assert.equal(db.identity.findMessage("ABC12"), null, "a part of a key id is not a key id");
  assert.equal(db.identity.findMessage(""), null);
  assert.equal(db.identity.findMessage("A".repeat(65)), null, "over 64 characters is not looked up");
  db.close();
});

test("a bare key id of an expired or deleted message stays hidden, as its full sid does", () => {
  const { db, clock } = openTemp();
  db.messages.upsert(textMessage(PEER, "EXPIRE", T0, "pe curând", { expiresAt: clock.now + 1000 }));
  db.messages.upsert(textMessage(PEER, "GONE01", T0 + 1000, "va dispărea"));
  assert.ok(db.messages.get("EXPIRE") !== null);
  clock.now += 2000;
  db.messages.delete(sid(false, PEER, "GONE01"));
  for (const [bare, full] of [["EXPIRE", sid(false, PEER, "EXPIRE")], ["GONE01", sid(false, PEER, "GONE01")]]) {
    assert.equal(db.messages.get(full), null, `${full} is hidden`);
    assert.equal(db.messages.get(bare), null, `${bare} is hidden`);
    assert.equal(db.messages.visibleKey(bare), null);
  }
  db.close();
});

test("migration 12 runs on a version 11 file and creates messages_key_id", () => {
  assert.equal(SCHEMA_VERSION, 12);
  const path = join(tempDir("wazap-v12-"), "wazap.sqlite");
  const old = new (sqlite().DatabaseSync)(path);
  old.exec("PRAGMA foreign_keys = ON");
  old.exec("BEGIN IMMEDIATE");
  for (const migration of MIGRATIONS.filter((entry) => entry.version <= 11)) {
    old.exec(migration.sql);
    old.exec(`PRAGMA user_version = ${migration.version}`);
  }
  old.prepare("INSERT INTO meta(key, value) VALUES ('owner', ?)").run(ME);
  old.prepare("INSERT INTO contacts(id, phone_jid, name, updated_at) VALUES (1, ?, 'Ana', ?)").run(PEER, T0);
  old.prepare("INSERT INTO chats(id, jid, kind, contact_id) VALUES (1, ?, 'direct', 1)").run(PEER);
  old.prepare("INSERT INTO messages(id, chat_id, key_id, from_me, ts, type, text) VALUES (?, 1, 'OLD001', 0, ?, 'text', 'vechi')").run((T0 / 1000) * 1048576, T0);
  old.exec("COMMIT");
  const indexes = () => old.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'messages_key_id'").all();
  assert.equal(indexes().length, 0, "a version 11 file has no such index");
  old.close();

  const db = AccountDb.open(path, { now: () => T0 + 86_400_000, checkpointDelayMs: 0 });
  assert.equal(db.schemaVersion, 12);
  assert.equal(db.getMeta("migrated_v12") !== null, true);
  assert.equal(db.identity.findMessage("OLD001")?.sid, sid(false, PEER, "OLD001"), "the lookup works on the migrated file");
  db.close();
  const reader = new (sqlite().DatabaseSync)(path, { readOnly: true });
  try {
    const [index] = reader.prepare("SELECT sql FROM sqlite_master WHERE name = 'messages_key_id'").all();
    assert.match(index.sql.replace(/\s+/g, " "), /CREATE INDEX messages_key_id ON messages\(key_id\)/);
    assert.equal(reader.prepare("SELECT text FROM messages").all()[0].text, "vechi", "no row changed");
    const plan = reader.prepare("EXPLAIN QUERY PLAN SELECT id FROM messages WHERE key_id = ? LIMIT 2").all("OLD001");
    assert.match(plan.map((row) => row.detail).join("\n"), /messages_key_id/, "the lookup reads the index");
  } finally {
    reader.close();
  }
});

function setup(t) {
  const { svc, sock } = connectedService(WhatsAppService, { prefix: "wazap-bareid-", id: ME, name: "Me" });
  t.after(() => rmSync(svc.config.dataDir, { recursive: true, force: true }));
  const tools = schemaCheckedTools(svc, { allowWrite: false, allowLocalFiles: false });
  const bytes = new Map();
  svc.mediaBuffer = async (_sock, _sid, raw) => bytes.get(raw.key.id);
  const arrive = (chat, id, message, data) => {
    if (data !== undefined) bytes.set(id, data);
    sock.ev.emit("messages.upsert", {
      type: "notify",
      messages: [{ key: { remoteJid: chat, fromMe: false, id }, message, messageTimestamp: Math.floor(Date.now() / 1000) }],
    });
    return `false_${chat}_${id}`;
  };
  return { svc, ...tools, arrive };
}

const DOC = Buffer.from("not a real pdf, text only");
const doc = { documentMessage: { mimetype: "text/plain", fileName: "nota.txt", fileLength: DOC.length } };

test("the service, resolveMessageId, get_message and get_media take a bare key id", async (t) => {
  const { svc, call, arrive } = setup(t);
  const full = arrive(PEER, "3EB00005", doc, DOC);
  assert.equal(svc.hasMessage("3EB00005"), true);
  assert.equal(svc.hasMessage("3EB00099"), false);
  assert.equal(await resolveMessageId(svc, "3EB00005"), "3EB00005", "the bare id is a hit as given");

  const message = await call("get_message", { message_id: "3EB00005" });
  assert.equal(message.isError, undefined);
  assert.equal(message.structuredContent.message_id, full);

  const media = await call("get_media", { message_id: "3EB00005" });
  assert.equal(media.isError, undefined);
  assert.equal(media.structuredContent.original_filename, "nota.txt");
  assert.equal(media.structuredContent.type, "document");
});

test("through the tools, a bare key id held by two chats is MESSAGE_NOT_FOUND and the chat form still opens it", async (t) => {
  const { svc, call, arrive } = setup(t);
  arrive(PEER, "DUP001", doc, DOC);
  arrive(GROUP, "DUP001", doc, DOC);
  assert.equal(svc.hasMessage("DUP001"), false);
  assert.equal(textError(await call("get_media", { message_id: "DUP001" })).error, "MESSAGE_NOT_FOUND");
  assert.equal(textError(await call("get_message", { message_id: "DUP001" })).error, "MESSAGE_NOT_FOUND");
  const one = await call("get_message", { message_id: `${PEER}_DUP001` });
  assert.equal(one.isError, undefined);
  assert.equal(one.structuredContent.message_id, `false_${PEER}_DUP001`);
});

test("through the tools, a bare key id of a deleted message is MESSAGE_NOT_FOUND, as its full sid is", async (t) => {
  const { svc, call, arrive } = setup(t);
  const full = arrive(PEER, "GONE01", doc, DOC);
  assert.equal(svc.hasMessage("GONE01"), true);
  svc.db.messages.delete(full);
  assert.equal(svc.hasMessage("GONE01"), false);
  assert.equal(textError(await call("get_media", { message_id: full })).error, "MESSAGE_NOT_FOUND");
  assert.equal(textError(await call("get_media", { message_id: "GONE01" })).error, "MESSAGE_NOT_FOUND");
});

test("a bare key id of a message from a #private contact answers as its full sid does", async (t) => {
  const { svc, call, arrive } = setup(t);
  const full = arrive(PEER, "PRIV01", doc, DOC);
  svc.db.identity.updateFields(PEER, { addTags: ["private"] });
  const byFull = await call("get_message", { message_id: full });
  const byBare = await call("get_message", { message_id: "PRIV01" });
  assert.equal(byBare.isError, byFull.isError);
  assert.deepEqual(byBare.structuredContent, byFull.structuredContent);
});
