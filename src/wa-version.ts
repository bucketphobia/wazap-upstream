/** The WhatsApp Web version announced at handshake. */

import { fetchLatestWaWebVersion, type WAVersion } from "baileys";
import { logError } from "./logger.js";

/**
 * Used when web.whatsapp.com cannot be reached. Baileys 7.0.0-rc14 ships
 * 2.3000.1043857760, which WhatsApp now refuses with close 405; this one was
 * current on 2026-12-01.
 */
export const FALLBACK_WA_VERSION: WAVersion = [2, 3000, 1056658690];

const REFRESH_MS = 6 * 3600_000;
const FETCH_TIMEOUT_MS = 5_000;
let cached: { version: WAVersion; at: number } | null = null;

/** Seam for tests. */
export const waVersionSource = { fetch: fetchLatestWaWebVersion };

/** The newest WA Web version, cached for a few hours, falling back to a pinned one. */
export async function resolveWaVersion(): Promise<WAVersion> {
  if (cached && Date.now() - cached.at < REFRESH_MS) return cached.version;
  try {
    const res = await waVersionSource.fetch({ signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.isLatest && Array.isArray(res.version) && res.version[2] >= FALLBACK_WA_VERSION[2]) {
      cached = { version: res.version as WAVersion, at: Date.now() };
      return cached.version;
    }
  } catch (err) {
    logError("wa version fetch", err);
  }
  return cached?.version ?? FALLBACK_WA_VERSION;
}

/** Forget the cached version (tests). */
export function resetWaVersionCache(): void {
  cached = null;
}
