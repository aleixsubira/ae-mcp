/**
 * Where test renders go, and the housekeeping that keeps the disk alive
 * (PwC show retro, 02/12/2026: the disk filled up six times in twelve days and
 * AE's disk cache reached 92 GB).
 *
 * Test renders without an explicit outputDir go to one folder that only these
 * tools write to. Before each render, files there older than a week are
 * deleted. ~/Desktop/ae_probe is NOT used for this: it holds the user's own
 * folders and frames.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Default output folder of render_frame, render_audio and render_preview. */
export const DEFAULT_PROBE_DIR = '~/Desktop/ae-mcp-pruebas';

/** Only what the render tools write is ever deleted. */
const PRUNABLE = /\.(png|aif|aiff|mp4|wav|mov)$/i;

export function expandHome(p: string): string {
  const t = p.trim();
  if (t === '~') { return os.homedir(); }
  if (t.indexOf('~/') === 0) { return path.join(os.homedir(), t.substring(2)); }
  return t;
}

/** True when `dir` is the default probe folder (however it is spelled). */
export function isProbeDir(dir: string | undefined): boolean {
  if (!dir || !dir.trim()) { return true; }
  return path.resolve(expandHome(dir)) === path.resolve(expandHome(DEFAULT_PROBE_DIR));
}

export interface PruneResult {
  folder: string;
  deleted: number;
  freedMB: number;
  keepDays: number;
  error?: string;
}

/**
 * Delete render files older than `keepDays` from the probe folder: top level
 * only, render extensions only, never folders. AE_MCP_PROBE_KEEP_DAYS changes
 * the age (0 turns the cleaning off).
 */
export function pruneProbeDir(now: number = Date.now()): PruneResult {
  const env = Number(process.env.AE_MCP_PROBE_KEEP_DAYS);
  const keepDays = isFinite(env) && env >= 0 && process.env.AE_MCP_PROBE_KEEP_DAYS !== undefined ? env : 7;
  const folder = path.resolve(expandHome(DEFAULT_PROBE_DIR));
  const result: PruneResult = { folder, deleted: 0, freedMB: 0, keepDays };
  if (keepDays === 0 || !fs.existsSync(folder)) { return result; }
  const limit = now - keepDays * 24 * 3600 * 1000;
  let freed = 0;
  try {
    for (const name of fs.readdirSync(folder)) {
      if (!PRUNABLE.test(name)) { continue; }
      const full = path.join(folder, name);
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.mtimeMs >= limit) { continue; }
      fs.unlinkSync(full);
      result.deleted++;
      freed += st.size;
    }
  } catch (error) {
    result.error = String(error);
  }
  result.freedMB = Math.round(freed / 1e6 * 10) / 10;
  return result;
}

/** AE's disk cache folders at their default place, with their size in GB. */
export function measureAeDiskCache(): Array<{ folder: string; sizeGB: number }> {
  const base = path.join(os.homedir(), 'Library', 'Caches', 'Adobe', 'After Effects');
  const out: Array<{ folder: string; sizeGB: number }> = [];
  if (!fs.existsSync(base)) { return out; }
  for (const version of fs.readdirSync(base)) {
    const vdir = path.join(base, version);
    let entries: string[] = [];
    try { entries = fs.readdirSync(vdir); } catch { continue; }
    for (const name of entries) {
      if (name.indexOf('Disk Cache') !== 0) { continue; }
      const folder = path.join(vdir, name);
      out.push({ folder, sizeGB: Math.round(folderSize(folder) / 1e9 * 10) / 10 });
    }
  }
  return out;
}

function folderSize(dir: string): number {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop() as string;
    let names: string[] = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      const full = path.join(d, n);
      try {
        const st = fs.lstatSync(full);
        if (st.isDirectory()) { stack.push(full); } else { total += st.size; }
      } catch { /* vanished while measuring */ }
    }
  }
  return total;
}
