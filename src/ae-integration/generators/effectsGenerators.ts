/**
 * Effects-related Script Generators
 *
 * Generates ES3-compatible ExtendScript for effect operations.
 */

import {
  escapeString,
  generateProjectCheck,
  generateCompAccess,
  generateLayerAccess,
  wrapInUndoGroup,
  generateResultObject,
  colorToES3,
  arrayToES3
} from './helpers.js';
import { EFFECT_MATCH_NAMES } from '../../types/aeTypes.js';

// Effect templates with preset configurations
const EFFECT_TEMPLATES: Record<string, {
  effects: Array<{
    matchName: string;
    properties: Record<string, any>;
  }>;
  description: string;
}> = {
  // Blur effects
  gaussianBlur: {
    effects: [{
      matchName: 'ADBE Gaussian Blur 2',
      properties: { 'Blurriness': 10 }
    }],
    description: 'Gaussian blur effect'
  },
  directionalBlur: {
    effects: [{
      matchName: 'ADBE Motion Blur',
      properties: { 'Direction': 0, 'Blur Length': 20 }
    }],
    description: 'Directional/motion blur'
  },
  glassBlur: {
    effects: [
      { matchName: 'ADBE Gaussian Blur 2', properties: { 'Blurriness': 50 } },
      { matchName: 'ADBE HUE SATURATION', properties: { 'Saturation': -20 } }
    ],
    description: 'Frosted glass effect'
  },

  // Color effects
  curves: {
    effects: [{
      matchName: 'ADBE CurvesCustom',
      properties: {}
    }],
    description: 'Curves color correction'
  },
  colorBalance: {
    effects: [{
      matchName: 'ADBE Color Balance 2',
      properties: {}
    }],
    description: 'Color balance adjustment'
  },
  brightnessContrast: {
    effects: [{
      matchName: 'ADBE Brightness & Contrast 2',
      properties: { 'Brightness': 0, 'Contrast': 0 }
    }],
    description: 'Brightness and contrast'
  },
  vibrance: {
    effects: [{
      matchName: 'ADBE Vibrance',
      properties: { 'Vibrance': 30, 'Saturation': 0 }
    }],
    description: 'Vibrance color enhancement'
  },

  // Stylistic effects
  glow: {
    effects: [{
      matchName: 'ADBE Glo2',
      properties: { 'Glow Threshold': 60, 'Glow Radius': 25, 'Glow Intensity': 1 }
    }],
    description: 'Glow effect'
  },
  dropShadow: {
    effects: [{
      matchName: 'ADBE Drop Shadow',
      properties: {
        'Opacity': 75,
        'Direction': 135,
        'Distance': 10,
        'Softness': 10
      }
    }],
    description: 'Drop shadow effect'
  },
  vignette: {
    effects: [{
      matchName: 'ADBE Ramp',
      properties: {
        'Start of Ramp': [0.5, 0.5],
        'End of Ramp': [0.5, 0],
        'Start Color': [0, 0, 0, 0],
        'End Color': [0, 0, 0, 1],
        'Ramp Shape': 2 // Radial
      }
    }],
    description: 'Vignette effect'
  },

  // Creative looks
  cinematicLook: {
    effects: [
      {
        matchName: 'ADBE CurvesCustom',
        properties: {}
      },
      {
        matchName: 'ADBE Vibrance',
        properties: { 'Vibrance': -15, 'Saturation': -10 }
      },
      {
        matchName: 'ADBE Brightness & Contrast 2',
        properties: { 'Brightness': -5, 'Contrast': 15 }
      }
    ],
    description: 'Cinematic film look'
  },
  vhsRetro: {
    effects: [
      {
        matchName: 'ADBE Noise',
        properties: { 'Amount of Noise': 8 }
      },
      {
        matchName: 'ADBE HUE SATURATION',
        properties: { 'Saturation': -30 }
      },
      {
        matchName: 'ADBE Brightness & Contrast 2',
        properties: { 'Contrast': -10 }
      }
    ],
    description: 'VHS retro look'
  },
  neonGlow: {
    effects: [
      {
        matchName: 'ADBE Glo2',
        properties: {
          'Glow Threshold': 40,
          'Glow Radius': 50,
          'Glow Intensity': 2
        }
      },
      {
        matchName: 'ADBE Vibrance',
        properties: { 'Vibrance': 50 }
      }
    ],
    description: 'Neon glow effect'
  },
  filmGrain: {
    effects: [{
      matchName: 'ADBE Add Grain',
      properties: {
        'Intensity': 0.5,
        'Size': 1.5
      }
    }],
    description: 'Film grain texture'
  },
  chromaticAberration: {
    effects: [
      // Simulated using channel shift (requires CC effects)
      {
        matchName: 'ADBE HUE SATURATION',
        properties: {}
      }
    ],
    description: 'Chromatic aberration effect'
  },
  duotone: {
    effects: [
      {
        matchName: 'ADBE Tritone',
        properties: {
          'Highlights': [1, 0.9, 0.8],
          'Midtones': [0.5, 0.3, 0.2],
          'Shadows': [0.1, 0.05, 0.1]
        }
      }
    ],
    description: 'Duotone color effect'
  }
};

/**
 * Generate script to apply an effect to a layer
 */
export function generateApplyEffect(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effect: string;
  properties?: Record<string, any>;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  // Resolve effect match name
  const matchName = EFFECT_MATCH_NAMES[params.effect] || params.effect;

  script += 'var effects = layer.property("Effects");\n';
  // Third-party plugins (Red Giant, Boris...) rarely answer to the name shown
  // in the Effect menu: Universe Electrify is «RG_UNI_Stylize_Electrify» and its
  // display name is «uni.Electrify». When the name given is not a match name,
  // look it up in app.effects by display name (exact first, then «contains»).
  // canAddProperty() is not reliable here: AE 2027 answers true for
  // «Electrify» and then addProperty() throws. Try it, and only on failure
  // look the name up.
  script += 'var wanted = "' + escapeString(matchName) + '";\n';
  script += 'var resolvedFrom = null;\n';
  script += 'var effect = null;\n';
  script += 'try { effect = effects.addProperty(wanted); } catch (addErr) { effect = null; }\n';
  script += 'if (!effect) {\n';
  script += '  var low = wanted.toLowerCase(), exact = [], part = [];\n';
  script += '  for (var ei = 0; ei < app.effects.length; ei++) {\n';
  script += '    var fx = app.effects[ei];\n';
  script += '    var dn = String(fx.displayName).toLowerCase(), mn = String(fx.matchName).toLowerCase();\n';
  script += '    if (dn === low || mn === low) exact.push(fx);\n';
  script += '    else if (dn.indexOf(low) >= 0 || mn.indexOf(low) >= 0) part.push(fx);\n';
  script += '  }\n';
  script += '  var pick = exact.length === 1 ? exact[0] : (exact.length === 0 && part.length === 1 ? part[0] : null);\n';
  script += '  if (!pick) {\n';
  script += '    var cands = exact.length ? exact : part, names = [];\n';
  script += '    for (var ci = 0; ci < cands.length && ci < 12; ci++) names.push(cands[ci].displayName + " = " + cands[ci].matchName);\n';
  script += '    throw new Error(cands.length ? ("Effect name is ambiguous: ' + escapeString(params.effect) + '. Candidates: " + names.join(" | ") + ". Pass the match name.") : "Effect not found or not installed: ' + escapeString(params.effect) + '. Use list_installed_effects to find its match name.");\n';
  script += '  }\n';
  script += '  resolvedFrom = wanted; wanted = pick.matchName;\n';
  script += '  effect = effects.addProperty(wanted);\n';
  script += '}\n';
  script += 'if (!effect) {\n';
  script += '  throw new Error("Effect not found or not installed: ' + escapeString(params.effect) + '");\n';
  script += '}\n';

  script += generateSetEffectProps('effect', params.properties || {});

  script += generateResultObject({
    effectName: 'effect.name',
    matchName: 'effect.matchName',
    effectIndex: 'effect.propertyIndex',
    resolvedFrom: 'resolvedFrom',
    modifiedProperties: 'modifiedProps',
    notFound: 'notFoundProps',
    failed: 'failedProps'
  });

  return wrapInUndoGroup(script, 'Apply Effect');
}

/**
 * ES3 that sets effect parameters by name and REPORTS what did not take,
 * instead of swallowing it. Before 30/11/2026 an unknown name or an
 * out-of-range value (Electrify «Distortion» 150, max 100) vanished silently
 * and the call still said success. Leaves modifiedProps, notFoundProps and
 * failedProps ({name, error}) in scope.
 */
function generateSetEffectProps(effectVar: string, properties: Record<string, any>): string {
  let script = 'var modifiedProps = [], notFoundProps = [], failedProps = [];\n';
  for (const propName in properties) {
    const value = properties[propName];
    let literal: string | null = null;
    if (Array.isArray(value)) literal = arrayToES3(value);
    else if (value && typeof value === 'object' && value.r !== undefined) literal = colorToES3(value);
    else if (typeof value === 'number' || typeof value === 'boolean') literal = String(value);
    else if (typeof value === 'string') literal = '"' + escapeString(value) + '"';
    const n = escapeString(propName);
    if (literal === null) {
      script += 'failedProps.push({ name: "' + n + '", error: "unsupported value type" });\n';
      continue;
    }
    script += 'var propRef = null;\n';
    script += 'try { propRef = ' + effectVar + '.property("' + n + '"); } catch (e) { propRef = null; }\n';
    script += 'if (!propRef) { notFoundProps.push("' + n + '"); } else {\n';
    script += '  try { propRef.setValue(' + literal + '); modifiedProps.push("' + n + '"); }\n';
    script += '  catch (e) { var msg = String(e.message || e); failedProps.push({ name: "' + n + '", error: msg + ((propRef.hasMin || propRef.hasMax) && msg.indexOf("range") < 0 ? " (range " + (propRef.hasMin ? propRef.minValue : "") + " to " + (propRef.hasMax ? propRef.maxValue : "") + ")" : "") }); }\n';
    script += '}\n';
  }
  return script;
}

/**
 * Generate script to apply an effect template
 */
export function generateApplyEffectTemplate(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  template: string;
  intensity?: number;
  customParams?: Record<string, any>;
}): string {
  const templateDef = EFFECT_TEMPLATES[params.template];
  if (!templateDef) {
    let script = 'throw new Error("Unknown effect template: ' + escapeString(params.template) + '");\n';
    return script;
  }

  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  const intensity = params.intensity !== undefined ? params.intensity / 100 : 1;

  script += 'var effects = layer.property("Effects");\n';
  script += 'var addedEffects = [];\n';

  for (let i = 0; i < templateDef.effects.length; i++) {
    const effectDef = templateDef.effects[i];
    script += '// Effect ' + (i + 1) + ': ' + effectDef.matchName + '\n';
    script += 'var effect' + i + ' = effects.addProperty("' + escapeString(effectDef.matchName) + '");\n';
    script += 'if (effect' + i + ') {\n';

    // Apply default properties scaled by intensity where applicable
    for (const propName in effectDef.properties) {
      let value = effectDef.properties[propName];

      // Apply custom params if provided
      if (params.customParams && params.customParams[propName] !== undefined) {
        value = params.customParams[propName];
      }

      // Scale numeric values by intensity
      if (typeof value === 'number' && intensity !== 1) {
        value = value * intensity;
      }

      script += '  try {\n';
      script += '    var propRef = effect' + i + '.property("' + escapeString(propName) + '");\n';
      script += '    if (propRef) {\n';

      if (Array.isArray(value)) {
        script += '      propRef.setValue(' + arrayToES3(value) + ');\n';
      } else {
        script += '      propRef.setValue(' + value + ');\n';
      }

      script += '    }\n';
      script += '  } catch (e) {}\n';
    }

    script += '  addedEffects.push({ name: effect' + i + '.name, index: effect' + i + '.propertyIndex });\n';
    script += '}\n';
  }

  script += 'var result = {};\n';
  script += 'result.template = "' + escapeString(params.template) + '";\n';
  script += 'result.effects = addedEffects;\n';
  script += 'result;\n';

  return wrapInUndoGroup(script, 'Apply Effect Template');
}

/**
 * Generate script to modify effect properties
 */
export function generateModifyEffectProperties(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectIndex?: number;
  effectName?: string;
  properties: Record<string, any>;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';

  if (params.effectIndex) {
    script += 'var effect = effects(' + params.effectIndex + ');\n';
  } else if (params.effectName) {
    script += 'var effect = effects.property("' + escapeString(params.effectName) + '");\n';
  } else {
    script += 'throw new Error("effectIndex or effectName must be provided");\n';
    return script;
  }

  script += 'if (!effect) {\n';
  script += '  throw new Error("Effect not found");\n';
  script += '}\n';

  script += generateSetEffectProps('effect', params.properties);

  script += generateResultObject({
    effectName: 'effect.name',
    modifiedProperties: 'modifiedProps',
    notFound: 'notFoundProps',
    failed: 'failedProps'
  });

  return wrapInUndoGroup(script, 'Modify Effect Properties');
}

/**
 * Generate script to remove an effect
 */
export function generateRemoveEffect(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectIndex?: number;
  effectName?: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';

  if (params.effectIndex) {
    script += 'var effect = effects(' + params.effectIndex + ');\n';
  } else if (params.effectName) {
    script += 'var effect = effects.property("' + escapeString(params.effectName) + '");\n';
  } else {
    script += 'throw new Error("effectIndex or effectName must be provided");\n';
    return script;
  }

  script += 'if (!effect) {\n';
  script += '  throw new Error("Effect not found");\n';
  script += '}\n';

  script += 'var removedName = effect.name;\n';
  script += 'effect.remove();\n';

  script += generateResultObject({
    success: 'true',
    removedEffect: 'removedName'
  });

  return wrapInUndoGroup(script, 'Remove Effect');
}

/**
 * Generate script to reorder effects
 */
export function generateReorderEffects(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectIndex?: number;
  effectName?: string;
  newIndex: number;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';

  if (params.effectIndex) {
    script += 'var effect = effects(' + params.effectIndex + ');\n';
  } else if (params.effectName) {
    script += 'var effect = effects.property("' + escapeString(params.effectName) + '");\n';
  } else {
    script += 'throw new Error("effectIndex or effectName must be provided");\n';
    return script;
  }

  script += 'if (!effect) {\n';
  script += '  throw new Error("Effect not found");\n';
  script += '}\n';

  // moveTo() invalidates this PropertyBase reference, so read everything we
  // need to report BEFORE the move. Touching `effect` afterwards throws
  // "ReferenceError: Object is invalid" and the reorder looks like it failed
  // when in fact it succeeded. Same pattern as generateRemoveEffect above.
  script += 'var movedName = effect.name;\n';
  script += 'var oldIndex = effect.propertyIndex;\n';
  script += 'var total = effects.numProperties;\n';

  script += 'var target = ' + params.newIndex + ';\n';
  script += 'if (target < 1 || target > total) {\n';
  script += '  throw new Error("newIndex out of range: " + target + " (layer has " + total + " effects)");\n';
  script += '}\n';

  script += 'effect.moveTo(target);\n';

  // Re-fetch by index to confirm the move actually landed, instead of echoing
  // back the index we were asked for.
  script += 'var landed = effects(target).name;\n';

  script += generateResultObject({
    success: 'true',
    effectName: 'movedName',
    previousIndex: 'oldIndex',
    newIndex: 'target',
    effectNowAtNewIndex: 'landed'
  });

  return wrapInUndoGroup(script, 'Reorder Effects');
}

/**
 * Generate script to copy effects between layers
 */
export function generateCopyEffects(params: {
  compId?: number;
  compName?: string;
  sourceLayerIndex?: number;
  sourceLayerName?: string;
  targetLayerIndex?: number;
  targetLayerName?: string;
  effectIndices?: number[];
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);

  // Get source layer
  script += generateLayerAccess('comp', params.sourceLayerIndex, params.sourceLayerName);
  script += 'var sourceLayer = layer;\n';

  // Get target layer
  script += generateLayerAccess('comp', params.targetLayerIndex, params.targetLayerName);
  script += 'var targetLayer = layer;\n';

  script += 'var sourceEffects = sourceLayer.property("Effects");\n';
  script += 'var targetEffects = targetLayer.property("Effects");\n';

  script += 'var copiedEffects = [];\n';

  if (params.effectIndices && params.effectIndices.length > 0) {
    script += 'var indices = ' + arrayToES3(params.effectIndices) + ';\n';
    script += 'for (var i = 0; i < indices.length; i++) {\n';
    script += '  var srcEffect = sourceEffects(indices[i]);\n';
  } else {
    script += 'for (var i = 1; i <= sourceEffects.numProperties; i++) {\n';
    script += '  var srcEffect = sourceEffects(i);\n';
  }

  script += '  if (srcEffect) {\n';
  script += '    var newEffect = targetEffects.addProperty(srcEffect.matchName);\n';
  script += '    if (newEffect) {\n';
  script += '      newEffect.name = srcEffect.name;\n';
  // Copy property values
  script += '      for (var p = 1; p <= srcEffect.numProperties; p++) {\n';
  script += '        try {\n';
  script += '          var srcProp = srcEffect(p);\n';
  script += '          var tgtProp = newEffect.property(srcProp.name);\n';
  script += '          if (tgtProp && srcProp.canSetValue) {\n';
  script += '            tgtProp.setValue(srcProp.value);\n';
  script += '          }\n';
  script += '        } catch (e) {}\n';
  script += '      }\n';
  script += '      copiedEffects.push(newEffect.name);\n';
  script += '    }\n';
  script += '  }\n';
  script += '}\n';

  // ⚠️ ESTO ESTABA ROTO PARA CUALQUIER LLAMADA. El resultado se emitia como un
  // bloque suelto («{ copiedEffects: copiedEffects, ... };»), que en ExtendScript
  // no es un objeto sino un bloque con etiquetas, y toda llamada moria con
  // «SyntaxError: Expected: ;». Detectado el 19/08 al intentar copiar cuatro
  // efectos entre dos capas. Ahora usa el mismo helper que el resto.
  script += generateResultObject({
    success: 'true',
    copiedEffects: 'copiedEffects',
    count: 'copiedEffects.length'
  });

  return wrapInUndoGroup(script, 'Copy Effects');
}

/**
 * Generate script to list effects on a layer
 */
export function generateListEffects(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';
  script += 'var effectList = [];\n';

  script += 'for (var i = 1; i <= effects.numProperties; i++) {\n';
  script += '  var effect = effects(i);\n';
  script += '  effectList.push({\n';
  script += '    index: i,\n';
  script += '    name: effect.name,\n';
  script += '    matchName: effect.matchName,\n';
  script += '    enabled: effect.enabled\n';
  script += '  });\n';
  script += '}\n';

  script += 'effectList;\n';

  return script;
}

/**
 * List the effects installed in this After Effects (app.effects): display
 * name, match name and category. The match name is what apply_effect needs
 * for third-party plugins (Red Giant Universe, VFX, Trapcode...).
 * filter: case-insensitive substring over display name, match name and category.
 */
export function generateListInstalledEffects(params: { filter?: string; limit?: number }): string {
  const filter = (params.filter || '').toLowerCase();
  const limit = params.limit && params.limit > 0 ? Math.floor(params.limit) : 300;
  let script = '';
  script += 'var f = "' + escapeString(filter) + '", out = [], total = 0;\n';
  script += 'for (var i = 0; i < app.effects.length; i++) {\n';
  script += '  var fx = app.effects[i];\n';
  script += '  var dn = String(fx.displayName), mn = String(fx.matchName), cat = String(fx.category);\n';
  script += '  if (f && (dn + "|" + mn + "|" + cat).toLowerCase().indexOf(f) < 0) continue;\n';
  script += '  total++;\n';
  script += '  if (out.length < ' + limit + ') out.push({ displayName: dn, matchName: mn, category: cat });\n';
  script += '}\n';
  script += generateResultObject({
    installed: 'app.effects.length',
    matching: 'total',
    returned: 'out.length',
    effects: 'out'
  });
  return script;
}

/**
 * Every parameter of one effect on a layer: index, name, matchName, type,
 * current value, range, dropdown items and expression. Topic groups
 * (the «twirl» headers of plugins like Optical Glow) come as kind "group"
 * with their children indented by depth, so names can be fed straight to
 * modify_effect_properties.
 */
export function generateGetEffectParams(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectIndex?: number;
  effectName?: string;
  time?: number;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';
  if (params.effectIndex) {
    script += 'var effect = effects(' + params.effectIndex + ');\n';
  } else if (params.effectName) {
    script += 'var effect = effects.property("' + escapeString(params.effectName) + '");\n';
  } else {
    script += 'throw new Error("effectIndex or effectName must be provided");\n';
    return script;
  }
  script += 'if (!effect) { throw new Error("Effect not found on this layer. Use list_effects."); }\n';

  const t = typeof params.time === 'number' ? String(params.time) : 'comp.time';
  script += 'var T = ' + t + ';\n';
  script += 'var VT = {};\n';
  script += 'VT[PropertyValueType.NO_VALUE] = "none"; VT[PropertyValueType.ThreeD_SPATIAL] = "3d_spatial"; VT[PropertyValueType.ThreeD] = "3d";\n';
  script += 'VT[PropertyValueType.TwoD_SPATIAL] = "2d_spatial"; VT[PropertyValueType.TwoD] = "2d"; VT[PropertyValueType.OneD] = "1d";\n';
  script += 'VT[PropertyValueType.COLOR] = "color"; VT[PropertyValueType.CUSTOM_VALUE] = "custom"; VT[PropertyValueType.MARKER] = "marker";\n';
  script += 'VT[PropertyValueType.LAYER_INDEX] = "layer"; VT[PropertyValueType.MASK_INDEX] = "mask"; VT[PropertyValueType.SHAPE] = "shape";\n';
  script += 'VT[PropertyValueType.TEXT_DOCUMENT] = "text";\n';
  script += 'var list = [];\n';
  script += 'function walk(g, depth) {\n';
  script += '  for (var i = 1; i <= g.numProperties; i++) {\n';
  script += '    var p = g.property(i);\n';
  script += '    if (!p) continue;\n';
  script += '    var e = { index: i, depth: depth, name: p.name, matchName: p.matchName };\n';
  script += '    if (p.propertyType !== PropertyType.PROPERTY) {\n';
  script += '      e.kind = "group"; list.push(e); walk(p, depth + 1); continue;\n';
  script += '    }\n';
  script += '    e.kind = "param";\n';
  script += '    e.type = VT[p.propertyValueType] || String(p.propertyValueType);\n';
  script += '    if (p.propertyValueType === PropertyValueType.NO_VALUE) { e.kind = "group"; list.push(e); continue; }\n';
  script += '    try { var v = p.valueAtTime(T, false); e.value = (v instanceof Array) ? v : (typeof v === "object" ? String(v) : v); } catch (err) { e.value = null; }\n';
  script += '    try { if (p.hasMin) e.min = p.minValue; if (p.hasMax) e.max = p.maxValue; } catch (err) {}\n';
  script += '    try { if (p.isDropdownEffect) { e.kind = "dropdown"; } } catch (err) {}\n';
  script += '    try { if (p.numKeys > 0) e.keys = p.numKeys; } catch (err) {}\n';
  script += '    try { if (p.expression) { e.expression = p.expression; e.expressionEnabled = p.expressionEnabled; } } catch (err) {}\n';
  script += '    list.push(e);\n';
  script += '  }\n';
  script += '}\n';
  script += 'walk(effect, 0);\n';
  script += generateResultObject({
    effectName: 'effect.name',
    matchName: 'effect.matchName',
    effectIndex: 'effect.propertyIndex',
    time: 'T',
    params: 'list'
  });
  return script;
}

/**
 * Get available effect templates
 */
export function getEffectTemplates(): Record<string, string> {
  const templates: Record<string, string> = {};
  for (const name in EFFECT_TEMPLATES) {
    templates[name] = EFFECT_TEMPLATES[name].description;
  }
  return templates;
}


/**
 * Rename an effect on a layer.
 *
 * Effect names are referenced BY NAME inside expressions
 * (`effect("Producto Escena 1")(1)`), so renaming one breaks every expression
 * that points at it, silently in the case of dropdown pseudo-effects. Read the
 * dependent expressions with get_expression before renaming and repair them
 * with set_expression afterwards.
 */
export function generateRenameEffect(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectIndex?: number;
  effectName?: string;
  newName: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';
  script += 'if (!effects) { throw new Error("Layer has no effects"); }\n';

  if (params.effectIndex) {
    script += 'var effect = effects.property(' + params.effectIndex + ');\n';
  } else if (params.effectName) {
    script += 'var effect = effects.property("' + escapeString(params.effectName) + '");\n';
  } else {
    script += 'throw new Error("effectIndex or effectName must be provided");\n';
    return script;
  }

  script += 'if (!effect) { throw new Error("Effect not found"); }\n';
  script += 'var previousName = effect.name;\n';
  script += 'effect.name = "' + escapeString(params.newName) + '";\n';
  script += 'var check = effects.property("' + escapeString(params.newName) + '");\n';

  script += generateResultObject({
    success: 'true',
    previousName: 'previousName',
    name: 'effect.name',
    effectIndex: 'effect.propertyIndex',
    resolvableByNewName: '(check ? true : false)'
  });

  return wrapInUndoGroup(script, 'Rename Effect');
}
