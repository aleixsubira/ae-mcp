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
