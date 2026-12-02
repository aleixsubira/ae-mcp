/**
 * Render through After Effects' own render queue, without disturbing the
 * user's queue (02/12/2026, PwC laser and mapping show).
 *
 * Why the AE queue and not Media Encoder: Media Encoder loses Trapcode Form in
 * that project, and comes out at the wrong size when the Output Module is not
 * on Match Source.
 *
 * Rules shared by every tool here:
 *   - if the queue is rendering, do nothing and say so;
 *   - otherwise unmark the items the user had marked, add ONE item of our own,
 *     render it, remove it, and mark the user's items again exactly as they were;
 *   - never write over an existing file: a taken name gets _2, _3...
 */

import {
  escapeString,
  generateProjectCheck,
  generateCompAccess,
  generateResultObject
} from './helpers.js';
import { DEFAULT_PROBE_DIR } from '../probeDir.js';

export interface QueueRenderSpan {
  /** Seconds from the comp start (same reference as workAreaStart). */
  start?: number;
  /** Seconds from the comp start, excluded. */
  end?: number;
}

/** Throws when the span is half given or backwards. Exported for tests. */
export function validateSpan(span: QueueRenderSpan): void {
  const hasStart = span.start !== undefined && span.start !== null;
  const hasEnd = span.end !== undefined && span.end !== null;
  if (hasStart !== hasEnd) {
    throw new Error('Give both start and end (seconds), or neither to use the work area');
  }
  if (hasStart && hasEnd) {
    const s = Number(span.start);
    const e = Number(span.end);
    if (!isFinite(s) || !isFinite(e)) {
      throw new Error('start and end must be numbers of seconds');
    }
    if (s < 0) {
      throw new Error('start cannot be negative');
    }
    if (e <= s) {
      throw new Error('end must be after start');
    }
  }
}

/** Basename with a safe charset, no folders, no extension. */
export function sanitizeBaseName(name: string): string {
  const base = String(name).replace(/\\/g, '/').split('/').pop() || '';
  const noExt = base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  return noExt.replace(/[^A-Za-z0-9_\-.]+/g, '_').replace(/^\.+/, '');
}

/**
 * Format and settings for the Output Module. Every attempt is wrapped: setting
 * names and values move between AE versions, so the tool reads back what AE
 * actually kept and reports it instead of trusting the write.
 */
interface OutputSpec {
  /** Output Module templates to try first, in order (exact names). */
  templates: string[];
  /** Format values to try with setSettings if no template applied. */
  formats: string[];
  /** Extra settings, each with candidate values tried in order. */
  extras: Array<{ keyPattern: string; values: Array<string | number | boolean>; want: string }>;
}

const AIFF_SPEC: OutputSpec = {
  templates: ['AIFF 48kHz'],
  formats: ['AIFF'],
  extras: [
    { keyPattern: 'audio.*sample.*rate|sample.*rate', values: [48000, '48000', '48.000 kHz', '48 kHz'], want: '48' },
    { keyPattern: 'audio.*bit.*depth|bit.*depth', values: ['24 Bit', '24 bit', 24, '24'], want: '24' },
    { keyPattern: 'audio.*channels', values: ['Stereo'], want: 'Stereo' }
  ]
};

const H264_SPEC: OutputSpec = {
  templates: ['H.264 - Match Render Settings - 15 Mbps', 'H.264 - Match Render Settings - 5 Mbps', 'H.264 - Match Render Settings - 40 Mbps'],
  formats: ['H.264'],
  extras: [
    { keyPattern: 'output.*audio', values: ['On', 'Auto'], want: 'On|Auto' },
    { keyPattern: 'audio.*sample.*rate|sample.*rate', values: [48000, '48000', '48.000 kHz', '48 kHz'], want: '48' },
    { keyPattern: '^resize$', values: [false, 'false'], want: 'false' },
    { keyPattern: '^crop$', values: [false, 'false'], want: 'false' }
  ]
};

function jsString(value: string | number | boolean): string {
  if (typeof value === 'string') {
    return '"' + escapeString(value) + '"';
  }
  return String(value);
}

/**
 * The ExtendScript body shared by render_audio and render_preview. Expects
 * `comp` to exist. Leaves `__res` with the result fields.
 */
function generateQueueRenderBody(opts: {
  span: QueueRenderSpan;
  outputDir: string;
  fileName?: string;
  suffix: string;
  extension: string;
  spec: OutputSpec;
  resolution?: 'full' | 'half' | 'third' | 'quarter';
}): string {
  const s = opts.span;
  const hasSpan = s.start !== undefined && s.start !== null;
  let script = '';

  script += 'var rq = app.project.renderQueue;\n';
  script += 'if (rq.rendering) {\n';
  script += '  throw new Error("The render queue is rendering. Nothing was done: try again when it finishes.");\n';
  script += '}\n';

  // Time span
  if (hasSpan) {
    script += 'var __start = ' + Number(s.start) + ';\n';
    script += 'var __end = ' + Number(s.end) + ';\n';
    script += 'if (__start >= comp.duration) { throw new Error("start is past the end of the comp (" + comp.duration + " s)"); }\n';
    script += 'if (__end > comp.duration) { __end = comp.duration; }\n';
    script += 'var __spanSource = "start/end";\n';
  } else {
    script += 'var __start = comp.workAreaStart;\n';
    script += 'var __end = comp.workAreaStart + comp.workAreaDuration;\n';
    script += 'var __spanSource = "work area";\n';
  }

  // Output folder
  script += 'var __folder = new Folder("' + escapeString(opts.outputDir) + '");\n';
  script += 'if (!__folder.exists && !__folder.create()) { throw new Error("Could not create the output folder: " + __folder.fsName); }\n';
  if (opts.fileName && sanitizeBaseName(opts.fileName)) {
    script += 'var __base = "' + escapeString(sanitizeBaseName(opts.fileName)) + '";\n';
  } else {
    script += 'function __two(n) { return (n < 10 ? "0" : "") + n; }\n';
    script += 'var __now = new Date();\n';
    script += 'var __stamp = __now.getFullYear() + __two(__now.getMonth() + 1) + __two(__now.getDate()) + "-" + __two(__now.getHours()) + __two(__now.getMinutes()) + __two(__now.getSeconds());\n';
    script += 'var __base = String(comp.name).replace(/[^A-Za-z0-9_\\-]+/g, "_") + "_' + escapeString(opts.suffix) + '_" + __stamp;\n';
  }

  // Remember and unmark the user's marked items. Kept as object references:
  // our item goes at the end and is removed, so nothing else moves.
  // Only QUEUED items render, and AE refuses to set `render` on items that are
  // DONE, stopped or rendering (show PwC, 02/12/2026): those stay as they are.
  script += 'var __marked = [], __leftAlone = 0;\n';
  script += 'for (var __i = 1; __i <= rq.numItems; __i++) {\n';
  script += '  var __it = rq.item(__i);\n';
  script += '  if (__it.status === RQItemStatus.QUEUED && __it.render) { __marked.push(__it); }\n';
  script += '  else if (__it.status !== RQItemStatus.QUEUED) { __leftAlone++; }\n';
  script += '}\n';
  script += 'var __restored = 0, __restoreErrors = [];\n';
  script += 'var __rqi = null, __out = null, __status = "", __t0 = new Date().getTime(), __elapsed = 0;\n';
  script += 'var __settingsLog = [], __kept = {};\n';

  script += 'try {\n';
  script += '  for (var __m = 0; __m < __marked.length; __m++) { __marked[__m].render = false; }\n';
  script += '  __rqi = rq.items.add(comp);\n';
  script += '  __rqi.timeSpanStart = __start;\n';
  script += '  __rqi.timeSpanDuration = __end - __start;\n';
  if (opts.resolution && opts.resolution !== 'full') {
    const res = { half: 'Half', third: 'Third', quarter: 'Quarter' }[opts.resolution];
    script += '  try { __rqi.setSettings({ "Resolution": "' + res + '" }); __settingsLog.push("Resolution ' + res + '"); } catch (eRes) { __settingsLog.push("Resolution not set: " + eRes.toString()); }\n';
  }
  script += '  var __om = __rqi.outputModule(1);\n';

  // Template first, then Format through setSettings.
  script += '  var __formatOk = false;\n';
  script += '  var __templates = [' + opts.spec.templates.map(jsString).join(', ') + '];\n';
  script += '  var __have = {}; try { for (var __k = 0; __k < __om.templates.length; __k++) { __have[__om.templates[__k]] = true; } } catch (eT) {}\n';
  script += '  for (var __t = 0; __t < __templates.length && !__formatOk; __t++) {\n';
  script += '    if (__have[__templates[__t]]) { try { __om.applyTemplate(__templates[__t]); __formatOk = true; __settingsLog.push("template " + __templates[__t]); } catch (eA) { __settingsLog.push("template failed " + __templates[__t] + ": " + eA.toString()); } }\n';
  script += '  }\n';
  script += '  var __formats = [' + opts.spec.formats.map(jsString).join(', ') + '];\n';
  script += '  for (var __f = 0; __f < __formats.length && !__formatOk; __f++) {\n';
  script += '    try { __om.setSettings({ "Format": __formats[__f] }); __formatOk = true; __settingsLog.push("format " + __formats[__f]); } catch (eF) { __settingsLog.push("format failed " + __formats[__f] + ": " + eF.toString()); }\n';
  script += '  }\n';
  script += '  if (!__formatOk) { throw new Error("After Effects would not take the output format (' + escapeString(opts.spec.formats.join(' / ')) + '). " + __settingsLog.join("; ")); }\n';

  // Extras: find the real key name, try the candidate values, read back.
  script += '  function __current() { try { return __om.getSettings(GetSettingsFormat.STRING); } catch (eG) { return {}; } }\n';
  script += '  function __findKey(pattern) { var cur = __current(), re = new RegExp(pattern, "i"), k; for (k in cur) { if (re.test(k)) { return k; } } return null; }\n';
  for (const ex of opts.spec.extras) {
    script += '  (function () {\n';
    script += '    var key = __findKey("' + escapeString(ex.keyPattern) + '");\n';
    script += '    if (!key) { __settingsLog.push("no setting matches ' + escapeString(ex.keyPattern) + '"); return; }\n';
    script += '    var want = new RegExp("' + escapeString(ex.want) + '", "i");\n';
    script += '    if (want.test(String(__current()[key]))) { __kept[key] = String(__current()[key]); return; }\n';
    script += '    var values = [' + ex.values.map((v) => jsString(v)).join(', ') + '];\n';
    script += '    for (var v = 0; v < values.length; v++) {\n';
    script += '      try { var o = {}; o[key] = values[v]; __om.setSettings(o); } catch (eS) { continue; }\n';
    script += '      if (want.test(String(__current()[key]))) { break; }\n';
    script += '    }\n';
    script += '    __kept[key] = String(__current()[key]);\n';
    script += '  })();\n';
  }

  // Output file: never over an existing one. AE may change the extension when
  // the file is assigned, so read the name back before checking.
  script += '  var __n = 1;\n';
  script += '  while (true) {\n';
  script += '    var __name = __base + (__n > 1 ? "_" + __n : "") + "' + escapeString(opts.extension) + '";\n';
  script += '    __om.file = new File(__folder.fsName + "/" + __name);\n';
  script += '    var __real = new File(__om.file.fsName);\n';
  script += '    if (!__real.exists) { __out = __real; break; }\n';
  script += '    __n++;\n';
  script += '    if (__n > 500) { throw new Error("No free file name for " + __base); }\n';
  script += '  }\n';

  script += '  rq.render();\n';
  script += '  __elapsed = (new Date().getTime() - __t0) / 1000;\n';
  script += '  __status = String(__rqi.status);\n';
  script += '  if (__rqi.status === RQItemStatus.DONE) { __status = "DONE"; }\n';
  script += '  else if (__rqi.status === RQItemStatus.USER_STOPPED) { __status = "USER_STOPPED"; }\n';
  script += '  else if (__rqi.status === RQItemStatus.ERR_STOPPED) { __status = "ERR_STOPPED"; }\n';
  script += '} finally {\n';
  script += '  if (__rqi) { try { __rqi.remove(); } catch (eRm) { __restoreErrors.push("could not remove our item: " + eRm.toString()); } }\n';
  script += '  for (var __r = 0; __r < __marked.length; __r++) {\n';
  script += '    try { __marked[__r].render = true; __restored++; } catch (eRe) { __restoreErrors.push("item " + __r + ": " + eRe.toString()); }\n';
  script += '  }\n';
  script += '}\n';

  // Check the file really is there. File.exists caches: re-instantiate.
  script += 'var __check = new File(__out.fsName);\n';
  script += 'for (var __w = 0; __w < 50 && !(__check.exists && __check.length > 0); __w++) { $.sleep(100); __check = new File(__out.fsName); }\n';
  script += 'if (__status !== "DONE" || !__check.exists || __check.length <= 0) {\n';
  script += '  throw new Error("Render did not finish (status " + __status + ", file " + (__check.exists ? "present" : "missing") + "): " + __out.fsName + ". Queue restored: " + __restored + " of " + __marked.length + " items marked again." + (__restoreErrors.length ? " " + __restoreErrors.join("; ") : ""));\n';
  script += '}\n';
  return script;
}

/**
 * render_audio: the audio of a comp to AIFF (48 kHz, 24 bit when AE takes it).
 */
export function generateRenderAudio(params: {
  compId?: number;
  compName?: string;
  start?: number;
  end?: number;
  outputDir?: string;
  fileName?: string;
}): string {
  validateSpan(params);
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += 'if (!comp.hasAudio) { throw new Error("The comp has no audio: " + comp.name); }\n';
  script += generateQueueRenderBody({
    span: params,
    outputDir: params.outputDir || DEFAULT_PROBE_DIR,
    fileName: params.fileName,
    suffix: 'audio',
    extension: '.aif',
    spec: AIFF_SPEC
  });
  script += generateResultObject({
    success: 'true',
    path: '__out.fsName',
    comp: 'comp.name',
    span: '__spanSource',
    start: '__start',
    end: '__end',
    durationSeconds: '__end - __start',
    elapsedSeconds: '__elapsed',
    bytes: '__check.length',
    outputSettings: '__kept',
    settingsLog: '__settingsLog',
    userItemsMarkedAgain: '__restored',
    userItemsThatWereMarked: '__marked.length',
    userItemsLeftAsTheyWere: '__leftAlone',
    restoreErrors: '__restoreErrors'
  });
  return script;
}

/**
 * render_preview: a short stretch of a comp to an H.264 MP4 with audio, so
 * Claude can watch and show movement without asking the user to render.
 */
export function generateRenderPreview(params: {
  compId?: number;
  compName?: string;
  start: number;
  end: number;
  outputDir?: string;
  fileName?: string;
  resolution?: 'full' | 'half' | 'third' | 'quarter';
}): string {
  if (params.start === undefined || params.end === undefined) {
    throw new Error('render_preview needs start and end (seconds)');
  }
  validateSpan(params);
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateQueueRenderBody({
    span: params,
    outputDir: params.outputDir || DEFAULT_PROBE_DIR,
    fileName: params.fileName,
    suffix: 'preview',
    extension: '.mp4',
    spec: H264_SPEC,
    resolution: params.resolution
  });
  script += generateResultObject({
    success: 'true',
    path: '__out.fsName',
    comp: 'comp.name',
    width: 'comp.width',
    height: 'comp.height',
    frameRate: 'comp.frameRate',
    start: '__start',
    end: '__end',
    durationSeconds: '__end - __start',
    elapsedSeconds: '__elapsed',
    bytes: '__check.length',
    hasAudio: 'comp.hasAudio',
    outputSettings: '__kept',
    settingsLog: '__settingsLog',
    userItemsMarkedAgain: '__restored',
    userItemsThatWereMarked: '__marked.length',
    userItemsLeftAsTheyWere: '__leftAlone',
    restoreErrors: '__restoreErrors'
  });
  return script;
}

/**
 * purge_cache: empty After Effects' memory caches and, unless disk is false,
 * its disk cache, when nothing is rendering (PwC show retro, 02/12/2026: the
 * disk cache reached 92 GB and the disk filled up six times). Never touches
 * the project. The disk cache goes through AE's own menu command, with dialogs
 * suppressed; the server measures the cache folder before and after.
 */
export function generatePurgeCache(params: { disk?: boolean }): string {
  let script = '';
  script += 'if (app.project && app.project.renderQueue.rendering) { throw new Error("The render queue is rendering. Nothing was purged."); }\n';
  script += 'var __memory = "purged";\n';
  script += 'try { app.purge(PurgeTarget.ALL_CACHES); } catch (eP) { __memory = "failed: " + eP.toString(); }\n';
  script += 'var __disk = "not asked";\n';
  if (params.disk !== false) {
    script += 'var __names = ["All Memory & Disk Cache...", "All Memory & Disk Cache\u2026", "All Memory & Disk Cache"];\n';
    script += 'var __id = 0, __name = "";\n';
    script += 'for (var __n = 0; __n < __names.length && !__id; __n++) { try { __id = app.findMenuCommandId(__names[__n]); __name = __names[__n]; } catch (eF) { __id = 0; } }\n';
    script += 'if (!__id) { __disk = "menu command not found (After Effects not in English?): empty it in Preferences > Media & Disk Cache"; }\n';
    script += 'else {\n';
    script += '  var __sup = false; try { app.beginSuppressDialogs(); __sup = true; } catch (eS) {}\n';
    script += '  try { app.executeCommand(__id); __disk = "menu command run: " + __name; }\n';
    script += '  catch (eC) { __disk = "menu command failed: " + eC.toString(); }\n';
    script += '  finally { if (__sup) { try { app.endSuppressDialogs(false); } catch (eE) {} } }\n';
    script += '}\n';
  }
  script += generateResultObject({
    success: 'true',
    memoryCaches: '__memory',
    diskCache: '__disk'
  });
  return script;
}
