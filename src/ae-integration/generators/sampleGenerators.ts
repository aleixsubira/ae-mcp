/**
 * sample_properties: read values from AE frame by frame and write them to a
 * JSON file (02/12/2026, PwC show: measuring the globe to match the laser).
 *
 * get_comp_report samples only Position, Scale and Opacity, rounded, and
 * get_effect_params reads one instant per call. This reads any property
 * (transform, camera, effects such as Trapcode Form, masks, shapes, time
 * remap) with valueAtTime(t, false), the value after its expression, for every
 * frame of a span, in one call.
 *
 * Entries:
 *   - { layer, path }: a property by names or match names, from the layer down.
 *   - { layer, attribute }: active (per frame), enabled, inPoint, outPoint,
 *     startTime, stretch (once).
 *   - { expression, dimensions }: the value an expression returns, such as
 *     thisComp.layer("ESPANA").toComp([0,0,0]). ExtendScript has no toComp, so
 *     the expression runs on an expression control of a temporary shape layer
 *     that is removed at the end. That is the only thing that touches the
 *     project, and the result says so (projectChanged).
 *
 * Every entry may name another comp and a timeOffset: it is read at
 * t + timeOffset, where t is the time of the main comp. The caller works out
 * the offset of a nested comp (layer start, stretch); nothing is guessed here.
 */

import { escapeString, generateCompAccess, generateProjectCheck } from './helpers.js';
import { DEFAULT_PROBE_DIR } from '../probeDir.js';
import { sanitizeBaseName } from './renderQueueGenerators.js';

export interface SampleEntry {
  label?: string;
  comp?: string;
  layer?: string | number;
  path?: string[] | string;
  attribute?: 'active' | 'enabled' | 'inPoint' | 'outPoint' | 'startTime' | 'stretch';
  expression?: string;
  dimensions?: 1 | 2 | 3;
  timeOffset?: number;
}

export interface SampleParams {
  compId?: number;
  compName?: string;
  properties: SampleEntry[];
  fromFrame?: number;
  toFrame?: number;
  start?: number;
  end?: number;
  step?: number;
  decimals?: number;
  outputDir?: string;
  fileName?: string;
}

const ATTRIBUTES = ['active', 'enabled', 'inPoint', 'outPoint', 'startTime', 'stretch'];
export const MAX_FRAMES = 20000;
export const MAX_SAMPLES = 500000;

/** Checks the request and returns the entries in the shape the script reads. */
export function normalizeSampleEntries(entries: SampleEntry[]): Array<Record<string, unknown>> {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('properties needs at least one entry');
  }
  const seen: Record<string, boolean> = {};
  return entries.map((e, i) => {
    const kinds = [e.path !== undefined, e.attribute !== undefined, e.expression !== undefined].filter(Boolean).length;
    if (kinds !== 1) {
      throw new Error(`properties[${i}]: give exactly one of path, attribute or expression`);
    }
    let kind: string;
    let path: string[] = [];
    if (e.expression !== undefined) {
      kind = 'expression';
      if (!String(e.expression).trim()) { throw new Error(`properties[${i}]: empty expression`); }
      if (e.dimensions !== undefined && [1, 2, 3].indexOf(Number(e.dimensions)) < 0) {
        throw new Error(`properties[${i}]: dimensions is 1, 2 or 3`);
      }
    } else {
      if (e.layer === undefined || e.layer === '') { throw new Error(`properties[${i}]: layer is needed with path or attribute`); }
      if (e.attribute !== undefined) {
        kind = 'attribute';
        if (ATTRIBUTES.indexOf(e.attribute) < 0) { throw new Error(`properties[${i}]: attribute is one of ${ATTRIBUTES.join(', ')}`); }
      } else {
        kind = 'property';
        path = Array.isArray(e.path) ? e.path.map(String) : String(e.path).split('>').map(s => s.trim());
        path = path.filter(s => s.length > 0);
        if (path.length === 0) { throw new Error(`properties[${i}]: empty path`); }
      }
    }
    if (e.timeOffset !== undefined && !isFinite(Number(e.timeOffset))) {
      throw new Error(`properties[${i}]: timeOffset must be a number of seconds`);
    }
    let label = e.label !== undefined && String(e.label).trim() ? String(e.label).trim()
      : kind === 'expression' ? 'expression_' + (i + 1)
      : String(e.layer) + (kind === 'attribute' ? '.' + e.attribute : '/' + path.join('/'));
    if (seen[label]) { label = label + '_' + (i + 1); }
    seen[label] = true;
    return {
      label,
      kind,
      comp: e.comp !== undefined ? String(e.comp) : null,
      layer: e.layer !== undefined ? e.layer : null,
      path,
      attribute: e.attribute !== undefined ? e.attribute : null,
      expression: e.expression !== undefined ? String(e.expression) : null,
      dimensions: e.dimensions !== undefined ? Number(e.dimensions) : 3,
      timeOffset: e.timeOffset !== undefined ? Number(e.timeOffset) : 0
    };
  });
}

/** JSON is a valid ES3 literal once the two JS line separators are escaped. */
function toES3Literal(value: unknown): string {
  return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function generateSampleProperties(params: SampleParams): string {
  const entries = normalizeSampleEntries(params.properties);
  const step = params.step === undefined ? 1 : Math.floor(Number(params.step));
  if (!(step >= 1)) { throw new Error('step is a whole number of frames, 1 or more'); }
  const hasFrames = params.fromFrame !== undefined || params.toFrame !== undefined;
  const hasSeconds = params.start !== undefined || params.end !== undefined;
  if (hasFrames && hasSeconds) { throw new Error('give the span in frames (fromFrame, toFrame) or in seconds (start, end), not both'); }
  if (hasFrames && (params.fromFrame === undefined || params.toFrame === undefined)) { throw new Error('fromFrame needs toFrame'); }
  if (hasSeconds && (params.start === undefined || params.end === undefined)) { throw new Error('start needs end'); }
  if (hasFrames && (Number(params.fromFrame) < 0 || Number(params.toFrame) < Number(params.fromFrame))) { throw new Error('toFrame must not be before fromFrame, and fromFrame not below 0'); }
  if (hasSeconds && (Number(params.start) < 0 || Number(params.end) < Number(params.start))) { throw new Error('end must not be before start, and start not below 0'); }
  const decimals = params.decimals === undefined ? 4 : Math.floor(Number(params.decimals));
  if (!(decimals >= 0 && decimals <= 10)) { throw new Error('decimals goes from 0 to 10'); }
  const outputDir = params.outputDir || DEFAULT_PROBE_DIR;

  let s = '';
  s += generateProjectCheck();
  s += 'if (app.project.renderQueue.rendering) { throw new Error("After Effects is rendering. Nothing was done: try again when it finishes."); }\n';
  s += generateCompAccess(params.compId, params.compName);
  s += 'var __spec = ' + toES3Literal(entries) + ';\n';
  s += 'var __t0 = new Date().getTime();\n';
  s += 'var __fd = comp.frameDuration;\n';

  // Span, in frames of the main comp from 0.
  if (hasFrames) {
    s += 'var __f0 = ' + Math.floor(Number(params.fromFrame)) + ', __f1 = ' + Math.floor(Number(params.toFrame)) + ';\n';
  } else if (hasSeconds) {
    s += 'var __f0 = Math.round(' + Number(params.start) + ' / __fd), __f1 = Math.round(' + Number(params.end) + ' / __fd);\n';
  } else {
    s += 'var __f0 = Math.round(comp.workAreaStart / __fd), __f1 = Math.round((comp.workAreaStart + comp.workAreaDuration) / __fd) - 1;\n';
  }
  s += 'var __last = Math.round(comp.duration / __fd) - 1;\n';
  s += 'if (__f0 > __last) { throw new Error("The span starts after the end of the comp (" + (__last + 1) + " frames)"); }\n';
  s += 'if (__f1 > __last) { __f1 = __last; }\n';
  s += 'var __frames = [], __times = [];\n';
  s += 'for (var __f = __f0; __f <= __f1; __f += ' + step + ') { __frames.push(__f); __times.push(__f * __fd); }\n';
  s += 'if (__frames.length > ' + MAX_FRAMES + ') { throw new Error("Too many frames (" + __frames.length + "): ask for a shorter span or a bigger step, at most ' + MAX_FRAMES + '"); }\n';
  s += 'if (__frames.length * __spec.length > ' + MAX_SAMPLES + ') { throw new Error("Too many samples (" + (__frames.length * __spec.length) + "): ask in parts, at most ' + MAX_SAMPLES + ' per call"); }\n';

  s += 'var __p = Math.pow(10, ' + decimals + ');\n';
  s += 'function __rd(v) {\n';
  s += '  if (typeof v === "number") { return isFinite(v) ? Math.round(v * __p) / __p : null; }\n';
  s += '  if (typeof v === "boolean" || typeof v === "string" || v === null || v === undefined) { return v === undefined ? null : v; }\n';
  s += '  if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) { a.push(__rd(v[i])); } return a; }\n';
  s += '  if (v instanceof Shape) { return { closed: v.closed, vertices: __rd(v.vertices), inTangents: __rd(v.inTangents), outTangents: __rd(v.outTangents) }; }\n';
  s += '  if (v instanceof TextDocument) { return v.text; }\n';
  s += '  return String(v);\n';
  s += '}\n';

  s += 'function __findComp(name) {\n';
  s += '  if (name === null) { return comp; }\n';
  s += '  for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); if (it instanceof CompItem && it.name === name) { return it; } }\n';
  s += '  throw new Error("Composition not found: " + name);\n';
  s += '}\n';
  s += 'function __findLayer(c, ref) {\n';
  s += '  var L = null;\n';
  s += '  if (typeof ref === "number") { if (ref >= 1 && ref <= c.numLayers) { L = c.layer(ref); } }\n';
  s += '  else { L = c.layer(ref); }\n';
  s += '  if (!L) { throw new Error("Layer not found in " + c.name + ": " + ref); }\n';
  s += '  return L;\n';
  s += '}\n';
  // A path may start below the layer's top groups: "Position" is looked for in
  // Transform, "Zoom" in Camera Options, an effect name in Effects.
  s += 'var __groups = ["ADBE Transform Group", "ADBE Camera Options Group", "ADBE Effect Parade", "ADBE Light Options Group", "ADBE Mask Parade", "ADBE Root Vectors Group", "ADBE Text Properties"];\n';
  s += 'function __findProp(L, path) {\n';
  s += '  var p = L.property(path[0]);\n';
  s += '  for (var g = 0; !p && g < __groups.length; g++) { var grp = L.property(__groups[g]); if (grp) { p = grp.property(path[0]); } }\n';
  s += '  if (!p) { throw new Error("Not found on " + L.name + ": " + path[0]); }\n';
  s += '  for (var i = 1; i < path.length; i++) { var n = p.property(path[i]); if (!n) { throw new Error("Not found under " + p.name + ": " + path[i]); } p = n; }\n';
  s += '  if (p.propertyType !== PropertyType.PROPERTY) { throw new Error(p.name + " is a group, not a property: go one level further"); }\n';
  s += '  if (p.propertyValueType === PropertyValueType.NO_VALUE || p.propertyValueType === PropertyValueType.CUSTOM_VALUE) { throw new Error(p.name + " has no value that can be read"); }\n';
  s += '  return p;\n';
  s += '}\n';

  s += 'var __series = [], __temps = [], __changed = false;\n';
  // Resolve every layer and property first: the temporary layers come after,
  // so layer numbers given by the caller still point where they meant.
  s += 'for (var __e = 0; __e < __spec.length; __e++) {\n';
  s += '  var __d = __spec[__e];\n';
  s += '  var __o = { label: __d.label, kind: __d.kind, timeOffset: __d.timeOffset };\n';
  s += '  try {\n';
  s += '    var __c = __findComp(__d.comp); __o.comp = __c.name;\n';
  s += '    if (__d.kind === "property") { var __L = __findLayer(__c, __d.layer); __o.layer = __L.name; __o.prop = __findProp(__L, __d.path); __o.path = __d.path; __o.property = __o.prop.name; __o.matchName = __o.prop.matchName; __o.hasExpression = __o.prop.expressionEnabled; }\n';
  s += '    else if (__d.kind === "attribute") { __o.L = __findLayer(__c, __d.layer); __o.layer = __o.L.name; __o.attribute = __d.attribute; }\n';
  s += '    else { __o.c = __c; __o.expression = __d.expression; __o.dimensions = __d.dimensions; }\n';
  s += '  } catch (eR) { __o.error = eR.toString(); }\n';
  s += '  __series.push(__o);\n';
  s += '}\n';

  s += 'try {\n';
  s += '  for (var __e = 0; __e < __series.length; __e++) {\n';
  s += '    var __o = __series[__e];\n';
  s += '    if (__o.error || __o.kind !== "expression") { continue; }\n';
  s += '    try {\n';
  s += '      var __T = __o.c.layers.addShape(); __changed = true; __temps.push(__T);\n';
  s += '      __T.name = "ae-mcp sample_properties (temporary)"; __T.moveToEnd();\n';
  s += '      var __fxName = __o.dimensions === 1 ? "ADBE Slider Control" : (__o.dimensions === 2 ? "ADBE Point Control" : "ADBE Point3D Control");\n';
  s += '      var __fx = __T.property("ADBE Effect Parade").addProperty(__fxName);\n';
  s += '      __o.prop = __fx.property(1);\n';
  s += '      __o.prop.expression = __o.expression;\n';
  s += '      __o.prop.valueAtTime(__times[0] + __o.timeOffset, false);\n';
  s += '      if (__o.prop.expressionError) { throw new Error("Expression error: " + __o.prop.expressionError); }\n';
  s += '      if (!__o.prop.expressionEnabled) { throw new Error("After Effects turned the expression off"); }\n';
  s += '    } catch (eX) { __o.error = eX.toString(); }\n';
  s += '  }\n';

  s += '  for (var __e = 0; __e < __series.length; __e++) {\n';
  s += '    var __o = __series[__e];\n';
  s += '    if (__o.error) { continue; }\n';
  s += '    try {\n';
  s += '      if (__o.kind === "attribute" && __o.attribute !== "active") { __o.value = __rd(__o.L[__o.attribute]); continue; }\n';
  s += '      var __vals = [];\n';
  s += '      for (var __k = 0; __k < __times.length; __k++) {\n';
  s += '        var __t = __times[__k] + __o.timeOffset;\n';
  s += '        __vals.push(__o.kind === "attribute" ? __o.L.activeAtTime(__t) : __rd(__o.prop.valueAtTime(__t, false)));\n';
  s += '      }\n';
  s += '      __o.values = __vals;\n';
  s += '      if (__o.kind === "expression" && __o.prop.expressionError) { __o.error = "Expression error: " + __o.prop.expressionError; delete __o.values; }\n';
  s += '    } catch (eV) { __o.error = eV.toString(); delete __o.values; }\n';
  s += '  }\n';
  s += '} finally {\n';
  s += '  for (var __x = 0; __x < __temps.length; __x++) { try { __temps[__x].remove(); } catch (eT) {} }\n';
  s += '}\n';

  // Plain objects only from here on: no AE objects in the file or the answer.
  s += 'var __out = [], __summary = [];\n';
  s += 'for (var __e = 0; __e < __series.length; __e++) {\n';
  s += '  var __o = __series[__e], __w = {}, __keys = ["label", "kind", "comp", "layer", "path", "property", "matchName", "hasExpression", "attribute", "expression", "dimensions", "timeOffset", "value", "values", "error"];\n';
  s += '  for (var __q = 0; __q < __keys.length; __q++) { if (__o[__keys[__q]] !== undefined) { __w[__keys[__q]] = __o[__keys[__q]]; } }\n';
  s += '  __out.push(__w);\n';
  s += '  var __sm = { label: __o.label };\n';
  s += '  if (__o.error) { __sm.error = __o.error; }\n';
  s += '  else if (__o.values) { __sm.first = __o.values[0]; __sm.last = __o.values[__o.values.length - 1]; }\n';
  s += '  else { __sm.value = __o.value; }\n';
  s += '  if (__sm.first && __sm.first.vertices) { __sm.first = __sm.first.vertices.length + " vertices"; __sm.last = __sm.last.vertices.length + " vertices"; }\n';
  s += '  __summary.push(__sm);\n';
  s += '}\n';

  s += 'function __esc(s) {\n';
  s += '  s = String(s); var out = "", c, code, h;\n';
  s += '  for (var i = 0; i < s.length; i++) {\n';
  s += '    c = s.charAt(i); code = s.charCodeAt(i);\n';
  s += '    if (c === "\\"") { out += "\\\\\\""; }\n';
  s += '    else if (c === "\\\\") { out += "\\\\\\\\"; }\n';
  s += '    else if (code < 32 || code > 126) { h = code.toString(16); while (h.length < 4) { h = "0" + h; } out += "\\\\u" + h; }\n';
  s += '    else { out += c; }\n';
  s += '  }\n';
  s += '  return "\\"" + out + "\\"";\n';
  s += '}\n';
  s += 'function __ser(v) {\n';
  s += '  if (v === null || v === undefined) { return "null"; }\n';
  s += '  var t = typeof v;\n';
  s += '  if (t === "number") { return isFinite(v) ? String(v) : "null"; }\n';
  s += '  if (t === "boolean") { return v ? "true" : "false"; }\n';
  s += '  if (t === "string") { return __esc(v); }\n';
  s += '  if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) { a.push(__ser(v[i])); } return "[" + a.join(",") + "]"; }\n';
  s += '  var o = []; for (var k in v) { if (v.hasOwnProperty(k) && typeof v[k] !== "function") { o.push(__esc(k) + ":" + __ser(v[k])); } }\n';
  s += '  return "{" + o.join(",") + "}";\n';
  s += '}\n';

  s += 'var __elapsed = (new Date().getTime() - __t0) / 1000;\n';
  s += 'var __doc = { comp: comp.name, frameRate: comp.frameRate, frameDuration: __fd, fromFrame: __frames[0], toFrame: __frames[__frames.length - 1], step: ' + step + ', decimals: ' + decimals + ', valueAfterExpression: true, projectChanged: __changed, frames: __frames, times: __rd(__times), series: __out };\n';
  s += 'var __txt = __ser(__doc);\n';

  // Output: never over an existing file.
  s += 'var __folder = new Folder("' + escapeString(outputDir) + '");\n';
  s += 'if (!__folder.exists && !__folder.create()) { throw new Error("Could not create the output folder: " + __folder.fsName); }\n';
  if (params.fileName) {
    s += 'var __base = "' + escapeString(sanitizeBaseName(params.fileName)) + '";\n';
  } else {
    s += 'function __two(n) { return (n < 10 ? "0" : "") + n; }\n';
    s += 'var __now = new Date();\n';
    s += 'var __base = String(comp.name).replace(/[^A-Za-z0-9_\\-]+/g, "_") + "_samples_" + __now.getFullYear() + __two(__now.getMonth() + 1) + __two(__now.getDate()) + "-" + __two(__now.getHours()) + __two(__now.getMinutes()) + __two(__now.getSeconds());\n';
  }
  s += 'var __file = null;\n';
  s += 'for (var __n = 1; __n <= 500; __n++) { var __cand = new File(__folder.fsName + "/" + __base + (__n > 1 ? "_" + __n : "") + ".json"); if (!__cand.exists) { __file = __cand; break; } }\n';
  s += 'if (!__file) { throw new Error("No free file name for " + __base); }\n';
  s += '__file.encoding = "UTF-8";\n';
  s += 'if (!__file.open("w")) { throw new Error("Could not open for writing: " + __file.fsName); }\n';
  s += '__file.write(__txt);\n';
  s += '__file.close();\n';
  s += 'var result = { success: true, path: __file.fsName, bytes: __txt.length, comp: comp.name, frames: __frames.length, fromFrame: __frames[0], toFrame: __frames[__frames.length - 1], step: ' + step + ', elapsedSeconds: __elapsed, projectChanged: __changed, series: __summary };\n';
  s += 'result;\n';
  return s;
}
