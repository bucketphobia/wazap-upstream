import { test } from "node:test";
import assert from "node:assert/strict";
import { FALLBACK_WA_VERSION, resolveWaVersion, resetWaVersionCache, waVersionSource } from "../dist/wa-version.js";

test("uses the fetched WA Web version and caches it", async () => {
  resetWaVersionCache();
  let calls = 0;
  waVersionSource.fetch = async () => { calls++; return { version: [2, 3000, 1999999999], isLatest: true }; };
  assert.deepEqual(await resolveWaVersion(), [2, 3000, 1999999999]);
  assert.deepEqual(await resolveWaVersion(), [2, 3000, 1999999999]);
  assert.equal(calls, 1);
});

test("falls back to the pinned version when the fetch fails or is stale", async () => {
  resetWaVersionCache();
  waVersionSource.fetch = async () => { throw new Error("offline"); };
  assert.deepEqual(await resolveWaVersion(), FALLBACK_WA_VERSION);
  resetWaVersionCache();
  waVersionSource.fetch = async () => ({ version: [2, 3000, 1043857760], isLatest: false });
  assert.deepEqual(await resolveWaVersion(), FALLBACK_WA_VERSION);
});
