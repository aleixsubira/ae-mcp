/**
 * Expression-related Script Generators
 *
 * Generates ES3-compatible ExtendScript for expression operations.
 */

import {
  escapeString,
  generateProjectCheck,
  generateCompAccess,
  generateLayerAccess,
  generatePropertyAccess,
  wrapInUndoGroup,
  generateResultObject
} from './helpers.js';

// Expression templates library
const EXPRESSION_TEMPLATES: Record<string, {
  expression: string;
  description: string;
  params?: Record<string, { type: string; default: any; description: string }>;
}> = {
  // Wiggle expressions
  wiggle: {
    expression: 'wiggle({{frequency}}, {{amplitude}})',
    description: 'Basic wiggle effect',
    params: {
      frequency: { type: 'number', default: 2, description: 'Oscillations per second' },
      amplitude: { type: 'number', default: 50, description: 'Maximum deviation' }
    }
  },
  wiggleSmooth: {
    expression: 'var freq = {{frequency}};\nvar amp = {{amplitude}};\nvar octaves = {{octaves}};\nvar mult = {{mult}};\nvar time_offset = {{timeOffset}};\nwiggle(freq, amp, octaves, mult, time + time_offset)',
    description: 'Smooth wiggle with octaves',
    params: {
      frequency: { type: 'number', default: 2, description: 'Oscillations per second' },
      amplitude: { type: 'number', default: 50, description: 'Maximum deviation' },
      octaves: { type: 'number', default: 1, description: 'Noise octaves' },
      mult: { type: 'number', default: 0.5, description: 'Amplitude multiplier' },
      timeOffset: { type: 'number', default: 0, description: 'Time offset' }
    }
  },
  wiggleFadeIn: {
    expression: 'var freq = {{frequency}};\nvar amp = {{amplitude}};\nvar fadeTime = {{fadeTime}};\nvar t = Math.min(time / fadeTime, 1);\nwiggle(freq, amp * t)',
    description: 'Wiggle that fades in over time',
    params: {
      frequency: { type: 'number', default: 2, description: 'Oscillations per second' },
      amplitude: { type: 'number', default: 50, description: 'Maximum deviation' },
      fadeTime: { type: 'number', default: 1, description: 'Fade in duration (seconds)' }
    }
  },
  wiggleFadeOut: {
    expression: 'var freq = {{frequency}};\nvar amp = {{amplitude}};\nvar fadeTime = {{fadeTime}};\nvar fadeStart = {{fadeStart}};\nvar t = Math.max(0, 1 - (time - fadeStart) / fadeTime);\nwiggle(freq, amp * t)',
    description: 'Wiggle that fades out over time',
    params: {
      frequency: { type: 'number', default: 2, description: 'Oscillations per second' },
      amplitude: { type: 'number', default: 50, description: 'Maximum deviation' },
      fadeTime: { type: 'number', default: 1, description: 'Fade out duration (seconds)' },
      fadeStart: { type: 'number', default: 2, description: 'Start time for fade out' }
    }
  },

  // Loop expressions
  loopCycle: {
    expression: 'loopOut("cycle")',
    description: 'Loop keyframes in a cycle'
  },
  loopPingpong: {
    expression: 'loopOut("pingpong")',
    description: 'Loop keyframes ping-pong style'
  },
  loopOffset: {
    expression: 'loopOut("offset")',
    description: 'Loop keyframes with continuous offset'
  },
  loopContinue: {
    expression: 'loopOut("continue")',
    description: 'Continue last keyframe velocity'
  },

  // Time expressions
  time: {
    expression: 'time',
    description: 'Current time in seconds'
  },
  clock: {
    expression: 'var d = new Date();\nvar h = d.getHours();\nvar m = d.getMinutes();\nvar s = d.getSeconds();\n(h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s',
    description: 'Current time as HH:MM:SS'
  },
  countdown: {
    expression: 'var total = {{totalSeconds}};\nvar remaining = Math.max(0, total - time);\nvar m = Math.floor(remaining / 60);\nvar s = Math.floor(remaining % 60);\n(m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s',
    description: 'Countdown timer',
    params: {
      totalSeconds: { type: 'number', default: 60, description: 'Total countdown time in seconds' }
    }
  },
  frameNumber: {
    expression: 'Math.floor(time * {{frameRate}}) + {{offset}}',
    description: 'Current frame number',
    params: {
      frameRate: { type: 'number', default: 30, description: 'Frames per second' },
      offset: { type: 'number', default: 1, description: 'Starting frame number' }
    }
  },

  // Linking expressions
  matchPosition: {
    expression: 'var targetLayer = thisComp.layer("{{targetLayer}}");\ntargetLayer.transform.position',
    description: 'Match position of another layer',
    params: {
      targetLayer: { type: 'string', default: 'Target', description: 'Name of target layer' }
    }
  },
  offsetPosition: {
    expression: 'var targetLayer = thisComp.layer("{{targetLayer}}");\nvar offset = [{{offsetX}}, {{offsetY}}];\ntargetLayer.transform.position + offset',
    description: 'Offset from another layer position',
    params: {
      targetLayer: { type: 'string', default: 'Target', description: 'Name of target layer' },
      offsetX: { type: 'number', default: 100, description: 'X offset' },
      offsetY: { type: 'number', default: 0, description: 'Y offset' }
    }
  },
  inverseRotation: {
    expression: 'var targetLayer = thisComp.layer("{{targetLayer}}");\n-targetLayer.transform.rotation',
    description: 'Inverse rotation of another layer',
    params: {
      targetLayer: { type: 'string', default: 'Target', description: 'Name of target layer' }
    }
  },
  followPath: {
    expression: 'var pathLayer = thisComp.layer("{{pathLayer}}");\nvar path = pathLayer.content("{{shapeName}}").path;\nvar progress = {{progress}};\npath.pointOnPath(progress)',
    description: 'Follow a path shape',
    params: {
      pathLayer: { type: 'string', default: 'Path Layer', description: 'Layer containing the path' },
      shapeName: { type: 'string', default: 'Path 1', description: 'Name of the shape path' },
      progress: { type: 'string', default: 'time / thisComp.duration', description: 'Progress expression (0-1)' }
    }
  },

  // Physics expressions
  bounce: {
    expression: 'var amplitude = {{amplitude}};\nvar frequency = {{frequency}};\nvar decay = {{decay}};\nvar numKeys = numKeys;\nif (numKeys > 0) {\n  var t = time - key(numKeys).time;\n  if (t > 0) {\n    var v = velocityAtTime(key(numKeys).time - 0.001);\n    value + v * amplitude * Math.sin(frequency * t * 2 * Math.PI) / Math.exp(decay * t);\n  } else {\n    value;\n  }\n} else {\n  value;\n}',
    description: 'Bouncy overshoot after keyframes',
    params: {
      amplitude: { type: 'number', default: 0.1, description: 'Bounce amplitude' },
      frequency: { type: 'number', default: 3, description: 'Bounce frequency' },
      decay: { type: 'number', default: 5, description: 'Decay rate' }
    }
  },
  inertia: {
    expression: 'var friction = {{friction}};\nvar numKeys = numKeys;\nif (numKeys > 0) {\n  var t = time - key(numKeys).time;\n  if (t > 0) {\n    var v = velocityAtTime(key(numKeys).time - 0.001);\n    value + v * (1 - Math.exp(-friction * t)) / friction;\n  } else {\n    value;\n  }\n} else {\n  value;\n}',
    description: 'Inertia/momentum after keyframes',
    params: {
      friction: { type: 'number', default: 5, description: 'Friction coefficient' }
    }
  },
  overshoot: {
    expression: 'var frequency = {{frequency}};\nvar decay = {{decay}};\nvar numKeys = numKeys;\nif (numKeys > 0) {\n  var t = time - key(numKeys).time;\n  if (t > 0) {\n    var startVal = key(numKeys).value;\n    var endVal = value;\n    var delta = endVal - startVal;\n    endVal + delta * Math.sin(frequency * t * Math.PI) * Math.exp(-decay * t);\n  } else {\n    value;\n  }\n} else {\n  value;\n}',
    description: 'Overshoot animation effect',
    params: {
      frequency: { type: 'number', default: 3, description: 'Oscillation frequency' },
      decay: { type: 'number', default: 5, description: 'Decay rate' }
    }
  },
  springy: {
    expression: 'var mass = {{mass}};\nvar stiffness = {{stiffness}};\nvar damping = {{damping}};\nvar numKeys = numKeys;\nif (numKeys > 0) {\n  var t = time - key(numKeys).time;\n  if (t > 0) {\n    var omega = Math.sqrt(stiffness / mass);\n    var zeta = damping / (2 * Math.sqrt(mass * stiffness));\n    var amplitude = velocityAtTime(key(numKeys).time - 0.001) / omega;\n    if (zeta < 1) {\n      var omegaD = omega * Math.sqrt(1 - zeta * zeta);\n      value + amplitude * Math.exp(-zeta * omega * t) * Math.sin(omegaD * t);\n    } else {\n      value;\n    }\n  } else {\n    value;\n  }\n} else {\n  value;\n}',
    description: 'Spring physics simulation',
    params: {
      mass: { type: 'number', default: 1, description: 'Mass' },
      stiffness: { type: 'number', default: 100, description: 'Spring stiffness' },
      damping: { type: 'number', default: 10, description: 'Damping coefficient' }
    }
  }
};

/**
 * Process expression template with parameters
 */
function processExpressionTemplate(
  templateName: string,
  params?: Record<string, any>
): string {
  const template = EXPRESSION_TEMPLATES[templateName];
  if (!template) {
    throw new Error('Unknown expression template: ' + templateName);
  }

  let expression = template.expression;

  // Replace parameters with values or defaults
  if (template.params) {
    for (const paramName in template.params) {
      const paramDef = template.params[paramName];
      const value = params && params[paramName] !== undefined
        ? params[paramName]
        : paramDef.default;
      const placeholder = '{{' + paramName + '}}';
      expression = expression.split(placeholder).join(String(value));
    }
  }

  return expression;
}

/**
 * Generate script to set an expression on a property
 */
export function generateSetExpression(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
  expression: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);
  script += generatePropertyAccess('layer', params.property);

  script += 'prop.expression = "' + escapeString(params.expression) + '";\n';

  script += generateResultObject({
    success: 'true',
    property: '"' + escapeString(params.property) + '"',
    expressionEnabled: 'prop.expressionEnabled'
  });

  return wrapInUndoGroup(script, 'Set Expression');
}

/**
 * Generate script to get expression from a property
 */
export function generateGetExpression(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);
  script += generatePropertyAccess('layer', params.property);

  // NOTE: a bare "{...};" at statement position is parsed by ExtendScript as a
  // BLOCK (labels + SyntaxError), not an object literal. Assign to a var instead.
  script += 'var result = {};\n';
  script += 'result.property = "' + escapeString(params.property) + '";\n';
  script += 'result.expression = prop.expression;\n';
  script += 'result.expressionEnabled = prop.expressionEnabled;\n';
  script += 'result.expressionError = prop.expressionError || null;\n';
  script += 'result;\n';

  return script;
}

/**
 * Generate script to remove expression from a property
 */
export function generateRemoveExpression(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);
  script += generatePropertyAccess('layer', params.property);

  script += 'prop.expression = "";\n';

  script += generateResultObject({
    success: 'true',
    property: '"' + escapeString(params.property) + '"'
  });

  return wrapInUndoGroup(script, 'Remove Expression');
}

/**
 * Generate script to enable/disable expression
 */
export function generateEnableExpression(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
  enabled: boolean;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);
  script += generatePropertyAccess('layer', params.property);

  script += 'prop.expressionEnabled = ' + params.enabled + ';\n';

  script += generateResultObject({
    success: 'true',
    property: '"' + escapeString(params.property) + '"',
    expressionEnabled: 'prop.expressionEnabled'
  });

  return wrapInUndoGroup(script, params.enabled ? 'Enable Expression' : 'Disable Expression');
}

/**
 * Generate script to add an expression control to a layer
 */
export function generateAddExpressionControl(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  controlType: string;
  controlName: string;
  defaultValue?: number | number[] | boolean | string;
  items?: string[];
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  // Map control types to effect match names
  const controlEffects: Record<string, string> = {
    slider: 'ADBE Slider Control',
    color: 'ADBE Color Control',
    point: 'ADBE Point Control',
    checkbox: 'ADBE Checkbox Control',
    dropdown: 'ADBE Dropdown Control',
    angle: 'ADBE Angle Control',
    layer: 'ADBE Layer Control'
  };

  const effectName = controlEffects[params.controlType];
  if (!effectName) {
    script += 'throw new Error("Unknown control type: ' + escapeString(params.controlType) + '");\n';
    return script;
  }

  script += 'var effect = layer.property("Effects").addProperty("' + effectName + '");\n';
  script += 'var effectIndex = effect.propertyIndex;\n';

  // A Dropdown Menu Control is a PSEUDO-EFFECT: setPropertyParameters does not
  // edit it, it regenerates it with a new matchName, and the custom effect name
  // is lost in the process (measured on AE 26.0: the effect comes back as
  // "Dropdown Menu Control"). So populate FIRST, then name. Any expression that
  // references the effect by name would otherwise be left pointing at nothing,
  // and AE does not raise an expression error for it.
  if (params.controlType === 'dropdown' && params.items && params.items.length > 0) {
    validateDropdownItems(params.items);
    script += 'effect.property(1).setPropertyParameters(' + arrayOfStringsToES3(params.items) + ');\n';
    script += 'effect = layer.property("Effects").property(effectIndex);\n';
  }

  script += 'effect.name = "' + escapeString(params.controlName) + '";\n';

  // Set default value based on control type
  if (params.defaultValue !== undefined) {
    const propNameMap: Record<string, string> = {
      slider: 'Slider',
      color: 'Color',
      point: 'Point',
      checkbox: 'Checkbox',
      angle: 'Angle',
      layer: 'Layer'
    };
    const propName = propNameMap[params.controlType];
    if (propName && params.controlType !== 'dropdown') {
      if (Array.isArray(params.defaultValue)) {
        script += 'effect.property("' + propName + '").setValue([' + params.defaultValue.join(', ') + ']);\n';
      } else if (typeof params.defaultValue === 'boolean') {
        script += 'effect.property("' + propName + '").setValue(' + (params.defaultValue ? 1 : 0) + ');\n';
      } else {
        script += 'effect.property("' + propName + '").setValue(' + params.defaultValue + ');\n';
      }
    }
  }

  script += generateResultObject({
    success: 'true',
    controlName: '"' + escapeString(params.controlName) + '"',
    controlType: '"' + escapeString(params.controlType) + '"',
    effectIndex: 'effect.propertyIndex'
  });

  return wrapInUndoGroup(script, 'Add Expression Control');
}

/**
 * Generate script to apply an expression template
 */
export function generateApplyExpressionTemplate(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  property: string;
  template: string;
  params?: Record<string, any>;
}): string {
  const expression = processExpressionTemplate(params.template, params.params);

  return generateSetExpression({
    compId: params.compId,
    compName: params.compName,
    layerIndex: params.layerIndex,
    layerName: params.layerName,
    property: params.property,
    expression: expression
  });
}

/**
 * Generate script to link properties with expression
 */
export function generateLinkProperties(params: {
  compId?: number;
  compName?: string;
  sourceLayerIndex?: number;
  sourceLayerName?: string;
  sourceProperty: string;
  targetLayerIndex?: number;
  targetLayerName?: string;
  targetProperty: string;
  offset?: number | number[];
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);

  // Build expression to link properties
  let targetLayerRef: string;
  if (params.targetLayerIndex) {
    targetLayerRef = 'thisComp.layer(' + params.targetLayerIndex + ')';
  } else if (params.targetLayerName) {
    targetLayerRef = 'thisComp.layer("' + escapeString(params.targetLayerName) + '")';
  } else {
    script += 'throw new Error("Target layer must be specified");\n';
    return script;
  }

  let expression = targetLayerRef + '.property("' + escapeString(params.targetProperty) + '").value';

  if (params.offset !== undefined) {
    if (Array.isArray(params.offset)) {
      expression += ' + [' + params.offset.join(', ') + ']';
    } else {
      expression += ' + ' + params.offset;
    }
  }

  // Set the expression on source property
  script += generateLayerAccess('comp', params.sourceLayerIndex, params.sourceLayerName);
  script += generatePropertyAccess('layer', params.sourceProperty);

  script += 'prop.expression = "' + escapeString(expression) + '";\n';

  script += generateResultObject({
    success: 'true',
    sourceProperty: '"' + escapeString(params.sourceProperty) + '"',
    linkedTo: '"' + escapeString(params.targetProperty) + '"'
  });

  return wrapInUndoGroup(script, 'Link Properties');
}

/**
 * Generate script to batch set expressions on multiple properties
 */
export function generateBatchSetExpressions(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  expressions: Array<{ property: string; expression: string }>;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var results = [];\n';

  for (let i = 0; i < params.expressions.length; i++) {
    const expr = params.expressions[i];
    script += '// Expression ' + (i + 1) + '\n';
    script += 'try {\n';
    script += '  var prop' + i + ' = layer;\n';

    // Navigate to property
    const path = expr.property.split('/');
    for (let j = 0; j < path.length; j++) {
      script += '  prop' + i + ' = prop' + i + '.property("' + escapeString(path[j]) + '");\n';
    }

    script += '  prop' + i + '.expression = "' + escapeString(expr.expression) + '";\n';
    script += '  results.push({ property: "' + escapeString(expr.property) + '", success: true });\n';
    script += '} catch (e) {\n';
    script += '  results.push({ property: "' + escapeString(expr.property) + '", success: false, error: e.toString() });\n';
    script += '}\n';
  }

  script += 'results;\n';

  return wrapInUndoGroup(script, 'Batch Set Expressions');
}

/**
 * Get available expression templates
 */
export function getExpressionTemplates(): Record<string, { description: string; params?: Record<string, any> }> {
  const templates: Record<string, { description: string; params?: Record<string, any> }> = {};
  for (const name in EXPRESSION_TEMPLATES) {
    templates[name] = {
      description: EXPRESSION_TEMPLATES[name].description,
      params: EXPRESSION_TEMPLATES[name].params
    };
  }
  return templates;
}


/**
 * Serialize a list of strings as an ES3 array literal.
 */
function arrayOfStringsToES3(items: string[]): string {
  const parts: string[] = [];
  for (const item of items) {
    parts.push('"' + escapeString(item) + '"');
  }
  return '[' + parts.join(', ') + ']';
}

/**
 * Reject item lists After Effects will refuse, so the caller gets a useful
 * message instead of a raw ExtendScript exception.
 * Measured against AE 26.0: empty names, duplicates and "|" all throw.
 */
export function validateDropdownItems(items: string[]): void {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('items must be a non-empty array of strings');
  }

  const seen: Record<string, boolean> = {};
  for (const item of items) {
    if (typeof item !== 'string') {
      throw new Error('Dropdown items must be strings, got: ' + typeof item);
    }
    if (item.trim().length === 0) {
      throw new Error('Dropdown items cannot be empty. After Effects rejects empty item names.');
    }
    if (item.indexOf('|') !== -1) {
      throw new Error('Dropdown items cannot contain "|": After Effects uses it as a separator. Offending item: ' + item);
    }
    if (seen[item]) {
      throw new Error('Duplicate dropdown item: "' + item + '". After Effects rejects duplicates.');
    }
    seen[item] = true;
  }
}

/**
 * Replace the items of an EXISTING Dropdown Menu Control.
 *
 * The effect name is captured and restored around the call: setPropertyParameters
 * regenerates the pseudo-effect and drops the custom name, which silently breaks
 * every expression of the form effect("My Dropdown")(1). Restoring the name is
 * what makes retrofitting already-built rigs safe.
 */
export function generateSetDropdownItems(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectName?: string;
  effectIndex?: number;
  items: string[];
}): string {
  validateDropdownItems(params.items);

  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';
  script += 'if (!effects) { throw new Error("Layer has no effects"); }\n';

  if (params.effectName) {
    script += 'var target = effects.property("' + escapeString(params.effectName) + '");\n';
    script += 'if (!target) { throw new Error("Effect not found: ' + escapeString(params.effectName) + '"); }\n';
    script += 'var targetIndex = target.propertyIndex;\n';
  } else if (params.effectIndex !== undefined) {
    script += 'var targetIndex = ' + params.effectIndex + ';\n';
    script += 'var target = effects.property(targetIndex);\n';
    script += 'if (!target) { throw new Error("No effect at index ' + params.effectIndex + '"); }\n';
  } else {
    script += 'throw new Error("Provide effectName or effectIndex");\n';
    return script;
  }

  script += 'var previousName = target.name;\n';
  script += 'var menu = target.property(1);\n';
  script += 'if (!menu.isDropdownEffect) { throw new Error("Not a Dropdown Menu Control: " + previousName); }\n';

  script += 'menu.setPropertyParameters(' + arrayOfStringsToES3(params.items) + ');\n';

  // The pseudo-effect was regenerated: re-fetch by index and put the name back.
  script += 'var restored = effects.property(targetIndex);\n';
  script += 'restored.name = previousName;\n';

  script += 'var readback = restored.property(1).propertyParameters;\n';
  script += 'var readbackList = [];\n';
  script += 'if (readback) { for (var ri = 0; ri < readback.length; ri++) { readbackList.push(readback[ri]); } }\n';

  script += generateResultObject({
    success: 'true',
    effectName: 'restored.name',
    nameRestored: '(restored.name === previousName)',
    effectIndex: 'targetIndex',
    matchName: 'restored.matchName',
    items: 'readbackList',
    itemCount: 'readbackList.length',
    selectedIndex: 'restored.property(1).value'
  });

  return wrapInUndoGroup(script, 'Set Dropdown Items');
}

/**
 * Read the items of a Dropdown Menu Control.
 * Requires the propertyParameters accessor (After Effects 26.0+).
 */
export function generateGetDropdownItems(params: {
  compId?: number;
  compName?: string;
  layerIndex?: number;
  layerName?: string;
  effectName?: string;
  effectIndex?: number;
}): string {
  let script = '';
  script += generateProjectCheck();
  script += generateCompAccess(params.compId, params.compName);
  script += generateLayerAccess('comp', params.layerIndex, params.layerName);

  script += 'var effects = layer.property("Effects");\n';
  script += 'if (!effects) { throw new Error("Layer has no effects"); }\n';

  if (params.effectName) {
    script += 'var target = effects.property("' + escapeString(params.effectName) + '");\n';
    script += 'if (!target) { throw new Error("Effect not found: ' + escapeString(params.effectName) + '"); }\n';
  } else if (params.effectIndex !== undefined) {
    script += 'var target = effects.property(' + params.effectIndex + ');\n';
    script += 'if (!target) { throw new Error("No effect at index ' + params.effectIndex + '"); }\n';
  } else {
    script += 'throw new Error("Provide effectName or effectIndex");\n';
    return script;
  }

  script += 'var menu = target.property(1);\n';
  script += 'if (!menu.isDropdownEffect) { throw new Error("Not a Dropdown Menu Control: " + target.name); }\n';
  script += 'var raw = menu.propertyParameters;\n';
  script += 'var list = [];\n';
  script += 'if (raw) { for (var i = 0; i < raw.length; i++) { list.push(raw[i]); } }\n';

  script += generateResultObject({
    success: 'true',
    effectName: 'target.name',
    effectIndex: 'target.propertyIndex',
    items: 'list',
    itemCount: 'list.length',
    selectedIndex: 'menu.value',
    selectedText: '(menu.valueText !== undefined ? menu.valueText : null)',
    readable: '(raw ? true : false)'
  });

  return script;
}

/**
 * set_expressions — poner la MISMA regla en muchas capas de muchas comps, en una
 * llamada, y devolver lo que habia antes.
 *
 * ⚠️ POR QUE HACE FALTA. `set_expression` es de una en una. Arreglar el enganche
 * del texto son doce capas repartidas por doce comps: con la herramienta de una
 * en una son doce llamadas a ciegas, sin ver el conjunto, y sin nada que decir
 * como estaba cada una antes por si hay que volver. Aleix, 09/09: «hazlas, no las
 * descubras luego cuando ya has hecho una por una».
 *
 * ⚠️ DEVUELVE LA EXPRESION ANTERIOR de cada propiedad. Es lo que hace la
 * operacion reversible: sin eso, tocar doce masters cerrados no tiene vuelta
 * atras salvo deshacer a mano.
 *
 * ⚠️ NO PARA EN EL PRIMER FALLO. Si una capa no existe o el nombre cambio, esa
 * entrada sale con su error y las demas se aplican igual. Parar a la mitad deja
 * el proyecto en un estado que no es ni el de antes ni el de despues.
 *
 * Todo va en UN SOLO grupo de deshacer, asi que en After Effects es un unico
 * paso de Deshacer, no doce.
 */
export function generateSetExpressions(params: {
  edits: Array<{
    compId?: number;
    compName?: string;
    layerIndex?: number;
    layerName?: string;
    property: string;
    expression: string;
  }>;
}): string {
  let script = '';
  script += generateProjectCheck();

  script += 'function __comp(id, nombre) {\n';
  script += '  var it, i;\n';
  script += '  for (i = 1; i <= app.project.numItems; i++) {\n';
  script += '    it = app.project.item(i);\n';
  script += '    if (!(it.numLayers !== undefined)) { continue; }\n';
  script += '    if (id !== null && it.id === id) { return it; }\n';
  script += '    if (id === null && nombre !== null && it.name === nombre) { return it; }\n';
  script += '  }\n';
  script += '  return null;\n';
  script += '}\n';

  // La ruta se resuelve igual que en set_expression: tramos separados por "/",
  // el primero puede ser Effects o un grupo de Transform.
  script += 'function __prop(layer, ruta) {\n';
  script += '  var partes = ruta.split("/"), p = layer, i;\n';
  script += '  for (i = 0; i < partes.length; i++) {\n';
  script += '    if (partes[i] === "") { continue; }\n';
  script += '    if (partes[i] === "Effects") { p = layer.property("ADBE Effect Parade"); }\n';
  script += '    else if (partes[i] === "Transform" && i === 0) { p = layer.property("ADBE Transform Group"); }\n';
  script += '    else { p = p.property(partes[i]); }\n';
  script += '    if (!p) { return null; }\n';
  script += '  }\n';
  script += '  return p;\n';
  script += '}\n';

  script += 'var __out = [];\n';

  for (const e of params.edits) {
    const id = typeof e.compId === 'number' ? String(e.compId) : 'null';
    const cn = e.compName ? '"' + escapeString(e.compName) + '"' : 'null';
    const li = typeof e.layerIndex === 'number' ? String(e.layerIndex) : 'null';
    const ln = e.layerName ? '"' + escapeString(e.layerName) + '"' : 'null';
    script += '(function(){\n';
    script += '  var fila = { comp: ' + (e.compName ? cn : id) + ', capa: ' + (e.layerName ? ln : li) + ', propiedad: "' + escapeString(e.property) + '" };\n';
    script += '  try {\n';
    script += '    var c = __comp(' + id + ', ' + cn + ');\n';
    script += '    if (!c) { throw new Error("no encuentro la composicion"); }\n';
    script += '    var L = ' + (e.layerName ? 'c.layer(' + ln + ')' : 'c.layer(' + li + ')') + ';\n';
    script += '    if (!L) { throw new Error("no encuentro la capa"); }\n';
    script += '    var p = __prop(L, "' + escapeString(e.property) + '");\n';
    script += '    if (!p) { throw new Error("no encuentro la propiedad"); }\n';
    script += '    fila.antes = p.expressionEnabled ? p.expression : null;\n';
    script += '    p.expression = "' + escapeString(e.expression) + '";\n';
    script += '    fila.ok = p.expressionEnabled;\n';
    script += '  } catch (err) { fila.ok = false; fila.error = String(err.message ? err.message : err); }\n';
    script += '  __out.push(fila);\n';
    script += '})();\n';
  }

  script += 'var __bien = 0, __mal = 0, __i;\n';
  script += 'for (__i = 0; __i < __out.length; __i++) { if (__out[__i].ok) { __bien++; } else { __mal++; } }\n';

  script += generateResultObject({
    aplicadas: '__bien',
    fallidas: '__mal',
    detalle: '__out'
  });

  return wrapInUndoGroup(script, 'Set Expressions');
}
