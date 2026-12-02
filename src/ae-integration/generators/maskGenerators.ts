/**
 * Mascaras y mates.
 *
 * ⚠️ POR QUE HACE FALTA. Sin mascaras ni mates no hay forma de decir «esta capa
 * solo se ve aqui». En el show de PwC (27/11/2026) cada luz es la nube encendida
 * vista a traves de un circulo de borde muy suave que viaja con la punta del rayo;
 * con las herramientas que habia, la unica via era el efecto Circulo en modo
 * plantilla, y su menu no se puede elegir por nombre. Aleix: «necesitamos control
 * absoluto»; eligio arreglar el conector (A) antes que buscar otro camino.
 *
 * Las mascaras quedan como mascaras normales de After Effects, con sus claves de
 * trazado, calado, opacidad y expansion: se retocan a mano igual que si las
 * hubiera dibujado una persona.
 *
 * Coordenadas: las de la capa (antes de su transformacion). En una capa del tamaño
 * de la comp, sin mover ni escalar, coinciden con las de la comp.
 */

import {
  escapeString,
  generateProjectCheck,
  generateCompAccess,
  generateLayerAccess,
  wrapInUndoGroup,
  generateResultObject,
  generatePropertyAccess,
  formatKeyframeValue
} from './helpers.js';

type MaskKey = {
  time: number;
  center?: [number, number];
  size?: [number, number];
  feather?: number;
  opacity?: number;
  expansion?: number;
  ease?: 'linear' | 'ease' | 'hold';
};

function num(v: unknown, def: number): string {
  return typeof v === 'number' && isFinite(v) ? String(v) : String(def);
}

/**
 * add_mask: una mascara de elipse o rectangulo, quieta o con claves.
 */
export function generateAddMask(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  name?: string;
  shape?: 'ellipse' | 'rect';
  center?: [number, number];
  size?: [number, number];
  feather?: number;
  opacity?: number;
  expansion?: number;
  mode?: 'add' | 'subtract' | 'intersect' | 'lighten' | 'darken' | 'difference' | 'none';
  inverted?: boolean;
  keys?: MaskKey[];
}): string {
  const shape = params.shape === 'rect' ? 'rect' : 'ellipse';
  const modes: Record<string, string> = {
    add: 'MaskMode.ADD', subtract: 'MaskMode.SUBTRACT', intersect: 'MaskMode.INTERSECT',
    lighten: 'MaskMode.LIGHTEN', darken: 'MaskMode.DARKEN', difference: 'MaskMode.DIFFERENCE',
    none: 'MaskMode.NONE'
  };
  const mode = modes[params.mode || 'add'] || 'MaskMode.ADD';
  const keys = Array.isArray(params.keys) ? params.keys : [];

  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  // Trazado de elipse con cuatro vertices y la constante de Bezier del circulo.
  script += 'function __forma(tipo, cx, cy, w, h) {\n';
  script += '  var s = new Shape(), rx = w / 2, ry = h / 2, k = 0.5522847498;\n';
  script += '  if (tipo === "rect") {\n';
  script += '    s.vertices = [[cx - rx, cy - ry], [cx + rx, cy - ry], [cx + rx, cy + ry], [cx - rx, cy + ry]];\n';
  script += '    s.inTangents = [[0,0],[0,0],[0,0],[0,0]]; s.outTangents = [[0,0],[0,0],[0,0],[0,0]];\n';
  script += '  } else {\n';
  script += '    s.vertices = [[cx, cy - ry], [cx + rx, cy], [cx, cy + ry], [cx - rx, cy]];\n';
  script += '    s.inTangents = [[-rx * k, 0], [0, -ry * k], [rx * k, 0], [0, ry * k]];\n';
  script += '    s.outTangents = [[rx * k, 0], [0, ry * k], [-rx * k, 0], [0, -ry * k]];\n';
  script += '  }\n';
  script += '  s.closed = true;\n';
  script += '  return s;\n';
  script += '}\n';
  script += 'function __suaviza(p, i, tipo) {\n';
  script += '  if (tipo === "hold") { p.setInterpolationTypeAtKey(i, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD); return; }\n';
  script += '  if (tipo === "ease") {\n';
  script += '    p.setInterpolationTypeAtKey(i, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);\n';
  script += '    var d = p.propertyValueType === PropertyValueType.TwoD ? 2 : 1, e = [], j;\n';
  script += '    for (j = 0; j < d; j++) { e.push(new KeyframeEase(0, 33.33)); }\n';
  script += '    if (p.propertyValueType !== PropertyValueType.SHAPE) { p.setTemporalEaseAtKey(i, e, e); }\n';
  script += '    return;\n';
  script += '  }\n';
  script += '  p.setInterpolationTypeAtKey(i, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR);\n';
  script += '}\n';

  const cx = params.center ? params.center[0] : null;
  const cy = params.center ? params.center[1] : null;
  const w = params.size ? params.size[0] : null;
  const h = params.size ? params.size[1] : null;

  script += 'var mascaras = layer.property("ADBE Mask Parade");\n';
  script += 'var m = mascaras.addProperty("ADBE Mask Atom");\n';
  if (params.name) { script += 'm.name = "' + escapeString(params.name) + '";\n'; }
  script += 'm.maskMode = ' + mode + ';\n';
  script += 'm.inverted = ' + (params.inverted ? 'true' : 'false') + ';\n';
  script += 'var __cx = ' + (cx === null ? 'layer.width / 2' : num(cx, 0)) + ';\n';
  script += 'var __cy = ' + (cy === null ? 'layer.height / 2' : num(cy, 0)) + ';\n';
  script += 'var __w = ' + (w === null ? 'layer.width / 2' : num(w, 100)) + ';\n';
  script += 'var __h = ' + (h === null ? 'layer.height / 2' : num(h, 100)) + ';\n';
  script += 'var pForma = m.property("ADBE Mask Shape");\n';
  script += 'var pCalado = m.property("ADBE Mask Feather");\n';
  script += 'var pOpac = m.property("ADBE Mask Opacity");\n';
  script += 'var pExp = m.property("ADBE Mask Offset");\n';
  script += 'pForma.setValue(__forma("' + shape + '", __cx, __cy, __w, __h));\n';
  if (typeof params.feather === 'number') { script += 'pCalado.setValue([' + params.feather + ', ' + params.feather + ']);\n'; }
  if (typeof params.opacity === 'number') { script += 'pOpac.setValue(' + params.opacity + ');\n'; }
  if (typeof params.expansion === 'number') { script += 'pExp.setValue(' + params.expansion + ');\n'; }

  // Claves: cada una puede cambiar centro, tamaño, calado, opacidad y expansion.
  // Lo que una clave no trae se mantiene como en la clave anterior (o el valor base).
  script += 'var __c = [__cx, __cy], __s = [__w, __h], nClaves = 0;\n';
  for (const k of keys) {
    const t = num(k.time, 0);
    const ease = k.ease === 'ease' ? 'ease' : k.ease === 'hold' ? 'hold' : 'linear';
    if (k.center) { script += '__c = [' + num(k.center[0], 0) + ', ' + num(k.center[1], 0) + '];\n'; }
    if (k.size) { script += '__s = [' + num(k.size[0], 100) + ', ' + num(k.size[1], 100) + '];\n'; }
    if (k.center || k.size) {
      script += 'pForma.setValueAtTime(' + t + ', __forma("' + shape + '", __c[0], __c[1], __s[0], __s[1]));\n';
      script += '__suaviza(pForma, pForma.nearestKeyIndex(' + t + '), "' + ease + '"); nClaves++;\n';
    }
    if (typeof k.feather === 'number') {
      script += 'pCalado.setValueAtTime(' + t + ', [' + k.feather + ', ' + k.feather + ']);\n';
      script += '__suaviza(pCalado, pCalado.nearestKeyIndex(' + t + '), "' + ease + '"); nClaves++;\n';
    }
    if (typeof k.opacity === 'number') {
      script += 'pOpac.setValueAtTime(' + t + ', ' + k.opacity + ');\n';
      script += '__suaviza(pOpac, pOpac.nearestKeyIndex(' + t + '), "' + ease + '"); nClaves++;\n';
    }
    if (typeof k.expansion === 'number') {
      script += 'pExp.setValueAtTime(' + t + ', ' + k.expansion + ');\n';
      script += '__suaviza(pExp, pExp.nearestKeyIndex(' + t + '), "' + ease + '"); nClaves++;\n';
    }
  }

  script += generateResultObject({
    success: 'true',
    layer: 'layer.name',
    mask: 'm.name',
    maskIndex: 'm.propertyIndex',
    keys: 'nClaves'
  });

  return wrapInUndoGroup(script, 'Add Mask');
}

/**
 * set_track_matte: una capa hace de mate de otra (After Effects 23 o posterior:
 * Layer.setTrackMatte). Con type "none" se quita.
 */
export function generateSetTrackMatte(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  matteLayerIndex?: number;
  matteLayerName?: string;
  type?: 'alpha' | 'alpha_inverted' | 'luma' | 'luma_inverted' | 'none';
  hideMatte?: boolean;
}): string {
  const types: Record<string, string> = {
    alpha: 'TrackMatteType.ALPHA', alpha_inverted: 'TrackMatteType.ALPHA_INVERTED',
    luma: 'TrackMatteType.LUMA', luma_inverted: 'TrackMatteType.LUMA_INVERTED'
  };
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  if (params.type === 'none') {
    script += 'if (typeof layer.removeTrackMatte === "function") { layer.removeTrackMatte(); } else { layer.trackMatteType = TrackMatteType.NO_TRACK_MATTE; }\n';
    script += generateResultObject({ success: 'true', layer: 'layer.name', matte: '"none"' });
    return wrapInUndoGroup(script, 'Remove Track Matte');
  }

  script += 'var mate = null;\n';
  if (typeof params.matteLayerIndex === 'number') {
    script += 'mate = comp.layer(' + params.matteLayerIndex + ');\n';
  } else if (params.matteLayerName) {
    script += 'for (var j = 1; j <= comp.numLayers; j++) { if (comp.layer(j).name === "' + escapeString(params.matteLayerName) + '") { mate = comp.layer(j); break; } }\n';
  }
  script += 'if (!mate) { throw new Error("Matte layer not found"); }\n';
  script += 'if (mate === layer) { throw new Error("A layer cannot be its own matte"); }\n';
  script += 'if (typeof layer.setTrackMatte !== "function") { throw new Error("This After Effects has no Layer.setTrackMatte (needs 23.0 or newer)"); }\n';
  script += 'layer.setTrackMatte(mate, ' + (types[params.type || 'alpha'] || 'TrackMatteType.ALPHA') + ');\n';
  if (params.hideMatte !== false) { script += 'mate.enabled = false;\n'; }
  script += generateResultObject({
    success: 'true',
    layer: 'layer.name',
    matte: 'mate.name',
    type: '"' + (params.type || 'alpha') + '"',
    matteHidden: 'mate.enabled === false'
  });
  return wrapInUndoGroup(script, 'Set Track Matte');
}

/**
 * set_keyframes: muchas claves de una propiedad en una sola llamada.
 *
 * ⚠️ POR QUE HACE FALTA. El estrobo del preset 3 del show de PwC (27/11/2026)
 * copia la curva de brillo de una referencia fotograma a fotograma: decenas de
 * claves de opacidad y de exposicion por capa. Con set_keyframe es una llamada
 * por clave. Aqui van todas juntas, en un solo paso de Deshacer, y quedan como
 * claves normales que se retocan a mano.
 */
export function generateSetKeyframes(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
  keys: Array<{ time: number; value: number | number[]; ease?: 'linear' | 'ease' | 'hold' }>;
  replace?: boolean;
}): string {
  const keys = Array.isArray(params.keys) ? params.keys : [];
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);
  script += generatePropertyAccess('layer', params.property);
  script += 'if (!prop.canVaryOverTime) { throw new Error("Property cannot have keyframes: ' + escapeString(params.property) + '"); }\n';
  if (params.replace) {
    script += 'while (prop.numKeys > 0) { prop.removeKey(prop.numKeys); }\n';
  }
  const times = keys.map((k) => String(Number(k.time)));
  const values = keys.map((k) => formatKeyframeValue(k.value as any));
  script += 'var __t = [' + times.join(', ') + '];\n';
  script += 'var __v = [' + values.join(', ') + '];\n';
  script += 'var __e = [' + keys.map((k) => '"' + (k.ease === 'ease' ? 'ease' : k.ease === 'hold' ? 'hold' : 'linear') + '"').join(', ') + '];\n';
  script += 'prop.setValuesAtTimes(__t, __v);\n';
  script += 'for (var i = 0; i < __t.length; i++) {\n';
  script += '  var ki = prop.nearestKeyIndex(__t[i]);\n';
  script += '  if (__e[i] === "hold") { prop.setInterpolationTypeAtKey(ki, KeyframeInterpolationType.HOLD, KeyframeInterpolationType.HOLD); }\n';
  script += '  else if (__e[i] === "ease") {\n';
  script += '    prop.setInterpolationTypeAtKey(ki, KeyframeInterpolationType.BEZIER, KeyframeInterpolationType.BEZIER);\n';
  script += '    var d = prop.propertyValueType === PropertyValueType.TwoD || prop.propertyValueType === PropertyValueType.TwoD_SPATIAL ? 2 : (prop.propertyValueType === PropertyValueType.ThreeD || prop.propertyValueType === PropertyValueType.ThreeD_SPATIAL ? 3 : 1);\n';
  script += '    var ee = []; for (var j = 0; j < d; j++) { ee.push(new KeyframeEase(0, 33.33)); }\n';
  script += '    if (prop.isSpatial) { ee = [new KeyframeEase(0, 33.33)]; }\n';
  script += '    prop.setTemporalEaseAtKey(ki, ee, ee);\n';
  script += '  }\n';
  script += '  else { prop.setInterpolationTypeAtKey(ki, KeyframeInterpolationType.LINEAR, KeyframeInterpolationType.LINEAR); }\n';
  script += '}\n';
  script += generateResultObject({
    success: 'true',
    layer: 'layer.name',
    property: '"' + escapeString(params.property) + '"',
    keys: 'prop.numKeys'
  });
  return wrapInUndoGroup(script, 'Set Keyframes');
}

/** A time in seconds from a number or a numeric string; null when absent or not a number. */
export function toSeconds(v: unknown): number | null {
  if (typeof v === 'number') { return isFinite(v) ? v : null; }
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return isFinite(n) ? n : null; }
  return null;
}

/**
 * add_layers: muchas capas de una vez, cada una con su fuente, tiempos, transformación,
 * modo, máscaras y claves. Para plantear una escena entera (el show de PwC, 27/11/2026:
 * unas 60 capas de rayos y luces) sin dos o tres llamadas por capa. No para en el primer
 * fallo: cada capa devuelve su fila. Un solo paso de Deshacer.
 */
export function generateAddLayers(params: {
  compId?: number;
  compName?: string;
  layers: Array<{
    itemId?: number;
    itemName?: string;
    name: string;
    startTime?: number | string;
    start?: number | string;
    inPoint?: number | string;
    outPoint?: number | string;
    anchor?: [number, number];
    position?: [number, number];
    scale?: [number, number];
    rotation?: number;
    opacity?: number;
    blend?: string;
    label?: number;
    enabled?: boolean;
    masks?: Array<{ shape?: 'ellipse' | 'rect'; center: [number, number]; size: [number, number]; feather?: number; mode?: string; inverted?: boolean; name?: string }>;
    effects?: Array<{ matchName: string; props?: Record<string, number | number[]> }>;
    keys?: Array<{ property: string; keys: Array<{ time: number; value: number | number[] }> }>;
  }>;
}): string {
  const blends: Record<string, string> = { normal: 'BlendingMode.NORMAL', add: 'BlendingMode.ADD', screen: 'BlendingMode.SCREEN', multiply: 'BlendingMode.MULTIPLY', overlay: 'BlendingMode.OVERLAY' };
  const modes: Record<string, string> = { add: 'MaskMode.ADD', subtract: 'MaskMode.SUBTRACT', intersect: 'MaskMode.INTERSECT' };
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += 'function __forma(tipo, cx, cy, w, h) {\n';
  script += '  var s = new Shape(), rx = w / 2, ry = h / 2, k = 0.5522847498;\n';
  script += '  if (tipo === "rect") { s.vertices = [[cx - rx, cy - ry], [cx + rx, cy - ry], [cx + rx, cy + ry], [cx - rx, cy + ry]]; s.inTangents = [[0,0],[0,0],[0,0],[0,0]]; s.outTangents = [[0,0],[0,0],[0,0],[0,0]]; }\n';
  script += '  else { s.vertices = [[cx, cy - ry], [cx + rx, cy], [cx, cy + ry], [cx - rx, cy]]; s.inTangents = [[-rx * k, 0], [0, -ry * k], [rx * k, 0], [0, ry * k]]; s.outTangents = [[rx * k, 0], [0, ry * k], [-rx * k, 0], [0, -ry * k]]; }\n';
  script += '  s.closed = true; return s;\n';
  script += '}\n';
  script += 'function __item(id, nombre) { var i, it; for (i = 1; i <= app.project.numItems; i++) { it = app.project.item(i); if ((id !== null && it.id === id) || (id === null && it.name === nombre)) { return it; } } return null; }\n';
  script += 'function __prop(layer, ruta) { var partes = ruta.split("/"), p = layer, i; for (i = 0; i < partes.length; i++) { if (partes[i] === "Effects") { p = layer.property("ADBE Effect Parade"); } else if (partes[i] === "opacity") { p = layer.property("ADBE Transform Group").property("ADBE Opacity"); } else if (partes[i] === "position") { p = layer.property("ADBE Transform Group").property("ADBE Position"); } else if (partes[i] === "scale") { p = layer.property("ADBE Transform Group").property("ADBE Scale"); } else if (partes[i] === "rotation") { p = layer.property("ADBE Transform Group").property("ADBE Rotate Z"); } else { p = p.property(partes[i]); } if (!p) { return null; } } return p; }\n';
  script += 'var __out = [];\n';
  for (const L of params.layers || []) {
    const id = typeof L.itemId === 'number' ? String(L.itemId) : 'null';
    const nm = L.itemName ? '"' + escapeString(L.itemName) + '"' : 'null';
    script += '(function(){\n';
    script += '  var fila = { capa: "' + escapeString(L.name) + '" };\n';
    script += '  try {\n';
    script += '    var src = __item(' + id + ', ' + nm + '); if (!src) { throw new Error("no encuentro la fuente"); }\n';
    script += '    var layer = comp.layers.add(src);\n';
    script += '    layer.name = "' + escapeString(L.name) + '";\n';
    // startTime is what modify_layer and every other tool call it, so that is what
    // callers pass; only `start` was read and the time was dropped without a word
    // (PwC show, 01/12 and 02/12/2026). Both names work, numbers or numeric strings.
    const startTime = toSeconds(L.startTime !== undefined ? L.startTime : L.start);
    const inPoint = toSeconds(L.inPoint);
    const outPoint = toSeconds(L.outPoint);
    if (startTime !== null) { script += '    layer.startTime = ' + startTime + ';\n'; }
    if (inPoint !== null) { script += '    layer.inPoint = ' + inPoint + ';\n'; }
    if (outPoint !== null) { script += '    layer.outPoint = ' + outPoint + ';\n'; }
    const tr = 'layer.property("ADBE Transform Group")';
    if (L.anchor) { script += '    ' + tr + '.property("ADBE Anchor Point").setValue([' + L.anchor[0] + ', ' + L.anchor[1] + ']);\n'; }
    if (L.position) { script += '    ' + tr + '.property("ADBE Position").setValue([' + L.position[0] + ', ' + L.position[1] + ']);\n'; }
    if (L.scale) { script += '    ' + tr + '.property("ADBE Scale").setValue([' + L.scale[0] + ', ' + L.scale[1] + ']);\n'; }
    if (typeof L.rotation === 'number') { script += '    ' + tr + '.property("ADBE Rotate Z").setValue(' + L.rotation + ');\n'; }
    if (typeof L.opacity === 'number') { script += '    ' + tr + '.property("ADBE Opacity").setValue(' + L.opacity + ');\n'; }
    if (L.blend && blends[L.blend]) { script += '    layer.blendingMode = ' + blends[L.blend] + ';\n'; }
    if (typeof L.label === 'number') { script += '    layer.label = ' + L.label + ';\n'; }
    if (L.enabled === false) { script += '    layer.enabled = false;\n'; }
    for (const m of L.masks || []) {
      script += '    var m = layer.property("ADBE Mask Parade").addProperty("ADBE Mask Atom");\n';
      if (m.name) { script += '    m.name = "' + escapeString(m.name) + '";\n'; }
      script += '    m.maskMode = ' + (modes[m.mode || 'add'] || 'MaskMode.ADD') + '; m.inverted = ' + (m.inverted ? 'true' : 'false') + ';\n';
      script += '    m.property("ADBE Mask Shape").setValue(__forma("' + (m.shape === 'rect' ? 'rect' : 'ellipse') + '", ' + m.center[0] + ', ' + m.center[1] + ', ' + m.size[0] + ', ' + m.size[1] + '));\n';
      if (typeof m.feather === 'number') { script += '    m.property("ADBE Mask Feather").setValue([' + m.feather + ', ' + m.feather + ']);\n'; }
    }
    for (const e of L.effects || []) {
      script += '    var fx = layer.property("ADBE Effect Parade").addProperty("' + escapeString(e.matchName) + '");\n';
      for (const k in (e.props || {})) {
        const v = (e.props as any)[k];
        script += '    fx.property("' + escapeString(k) + '").setValue(' + (Array.isArray(v) ? '[' + v.join(', ') + ']' : String(v)) + ');\n';
      }
    }
    for (const K of L.keys || []) {
      script += '    var pk = __prop(layer, "' + escapeString(K.property) + '"); if (!pk) { throw new Error("no encuentro ' + escapeString(K.property) + '"); }\n';
      script += '    pk.setValuesAtTimes([' + K.keys.map((k) => String(k.time)).join(', ') + '], [' + K.keys.map((k) => Array.isArray(k.value) ? '[' + k.value.join(', ') + ']' : String(k.value)).join(', ') + ']);\n';
    }
    script += '    fila.ok = true; fila.indice = layer.index;\n';
    script += '  } catch (err) { fila.ok = false; fila.error = String(err); }\n';
    script += '  __out.push(fila);\n';
    script += '})();\n';
  }
  script += 'var __bien = 0; for (var q = 0; q < __out.length; q++) { if (__out[q].ok) { __bien++; } }\n';
  script += generateResultObject({ success: 'true', creadas: '__bien', total: '__out.length', detalle: '__out' });
  return wrapInUndoGroup(script, 'Add Layers');
}

/**
 * delete_layers: borra varias capas por nombre en una llamada (un paso de Deshacer).
 * Para rehacer una escena planteada (27/11/2026) sin una llamada por capa. Devuelve
 * qué ha borrado y qué nombres no ha encontrado.
 */
export function generateDeleteLayers(params: { compId?: number; compName?: string; names: string[] }): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += 'var __n = [' + (params.names || []).map((n) => '"' + escapeString(n) + '"').join(', ') + '];\n';
  script += 'var __borradas = [], __faltan = [];\n';
  script += 'for (var a = 0; a < __n.length; a++) { var hecha = false; for (var i = comp.numLayers; i >= 1; i--) { if (comp.layer(i).name === __n[a]) { comp.layer(i).remove(); hecha = true; } } if (hecha) { __borradas.push(__n[a]); } else { __faltan.push(__n[a]); } }\n';
  script += generateResultObject({ success: 'true', borradas: '__borradas.length', faltan: '__faltan' });
  return wrapInUndoGroup(script, 'Delete Layers');
}
