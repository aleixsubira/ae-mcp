import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateSampleProperties, normalizeSampleEntries } from './sampleGenerators.js';

/**
 * A small After Effects made of plain objects, enough to run the generated
 * script: comps, layers, property groups, valueAtTime, expression controls
 * on a temporary layer, and files.
 */
function fakeAE(opts: { rendering?: boolean; existing?: string[] } = {}) {
  const PropertyType = { PROPERTY: 'PROPERTY', INDEXED_GROUP: 'INDEXED_GROUP', NAMED_GROUP: 'NAMED_GROUP' };
  const PropertyValueType = { NO_VALUE: 'NO_VALUE', CUSTOM_VALUE: 'CUSTOM_VALUE', OneD: 'OneD', ThreeD: 'ThreeD', SHAPE: 'SHAPE' };
  class Shape { closed = true; vertices: number[][]; inTangents: number[][]; outTangents: number[][];
    constructor(v: number[][]) { this.vertices = v; this.inTangents = v.map(() => [0, 0]); this.outTangents = v.map(() => [0, 0]); } }
  class TextDocument { text = ''; }
  const written: Record<string, string> = {};
  for (const p of opts.existing || []) { written[p] = '{}'; }
  class File { fsName: string; encoding = ''; private buf = '';
    constructor(p: string) { this.fsName = p; }
    get exists() { return this.fsName in written; }
    open() { return true; } write(t: string) { this.buf += t; } close() { written[this.fsName] = this.buf; } }
  class Folder { fsName: string; exists = true; constructor(p: string) { this.fsName = p; } create() { return true; } }

  function prop(name: string, matchName: string, fn: (t: number) => unknown, valueType = 'ThreeD') {
    return { name, matchName, propertyType: PropertyType.PROPERTY, propertyValueType: valueType, expressionEnabled: false,
      valueAtTime: (t: number, pre: boolean) => { assert.equal(pre, false); return fn(t); } };
  }
  function group(name: string, matchName: string, children: any[]) {
    return { name, matchName, propertyType: PropertyType.NAMED_GROUP, children,
      property(ref: string | number) {
        if (typeof ref === 'number') { return children[ref - 1] || null; }
        return children.find((c: any) => c.name === ref || c.matchName === ref) || null;
      },
      addProperty(matchName: string) {
        let expression = '';
        const ctl: any = { name: 'Point', matchName: matchName + '-0001', propertyType: PropertyType.PROPERTY, propertyValueType: 'ThreeD',
          expressionEnabled: true, expressionError: '',
          set expression(e: string) { expression = e; }, get expression() { return expression; },
          valueAtTime(t: number) {
            if (expression.indexOf('broken') >= 0) { ctl.expressionError = 'ReferenceError: broken is not defined'; ctl.expressionEnabled = false; return [0, 0, 0]; }
            return [t * 100, 50, 0];
          } };
        const fx = group(matchName, matchName, [ctl]);
        children.push(fx);
        return fx;
      } };
  }
  function layer(name: string, extra: any[] = [], attrs: any = {}) {
    const L: any = {
      name, startTime: 0, inPoint: 0, outPoint: 10, stretch: 100, enabled: true, ...attrs,
      activeAtTime: (t: number) => t >= (attrs.inPoint || 0) && t < (attrs.outPoint || 10),
      groups: [
        group('Transform', 'ADBE Transform Group', [prop('Position', 'ADBE Position', t => [t * 10 + 0.123456, 2, 3])]),
        group('Effects', 'ADBE Effect Parade', extra)
      ]
    };
    L.property = (ref: string) => L.groups.find((g: any) => g.name === ref || g.matchName === ref) || null;
    return L;
  }
  class CompItem { name: string; frameDuration = 1 / 30; frameRate = 30; duration = 10; workAreaStart = 0; workAreaDuration = 1; layersArr: any[];
    constructor(name: string, layers: any[]) {
      this.name = name; this.layersArr = layers;
      const self = this;
      for (const L of layers) { L.remove = () => { self.layersArr.splice(self.layersArr.indexOf(L), 1); }; }
      this.layers = {
        addShape() {
          const T = layer('Shape Layer 1');
          T.remove = () => { self.layersArr.splice(self.layersArr.indexOf(T), 1); };
          T.moveToEnd = () => { self.layersArr.splice(self.layersArr.indexOf(T), 1); self.layersArr.push(T); };
          self.layersArr.unshift(T);
          return T;
        }
      };
    }
    layers: any;
    get numLayers() { return this.layersArr.length; }
    layer(ref: string | number) { return typeof ref === 'number' ? this.layersArr[ref - 1] : this.layersArr.find(L => L.name === ref) || null; }
  }
  const land = layer('Land', [group('Form', 'tc Particular', [prop('Y Rotation', 'tc Form-0013', t => t * 6, 'OneD')])]);
  const mask = group('Masks', 'ADBE Mask Parade', [group('Mask 1', 'ADBE Mask Atom', [prop('Mask Path', 'ADBE Mask Shape', () => new Shape([[0, 0], [10, 0], [10, 10]]), 'SHAPE')])]);
  const masked = layer('CON_MASCARA', [], { inPoint: 0.5, outPoint: 10 });
  masked.groups.push(mask);
  const main = new CompItem('SECUENCIA', [layer('ESCENA_FINAL_FORM', [], { startTime: 55.1733 }), masked]);
  const inner = new CompItem('PRE_TIERRA_TUT', [land, layer('CAMARA_FORM')]);
  inner.duration = 100;
  const items = [main, inner];
  const app = { project: { renderQueue: { rendering: !!opts.rendering }, numItems: items.length, item: (i: number) => items[i - 1],
    itemByID: () => main, activeItem: main } };
  const globals = { app, File, Folder, CompItem, Shape, TextDocument, PropertyType, PropertyValueType };
  return {
    run(script: string) {
      const f = new Function(...Object.keys(globals), script + '\nreturn result;');
      return f(...Object.values(globals));
    },
    written, main, inner
  };
}

const base = { compName: 'SECUENCIA', outputDir: '/tmp/x', fileName: 'medida' };

describe('sample_properties', () => {
  it('reads properties by name, through Transform and Effects, frame by frame and after the expression', () => {
    const ae = fakeAE();
    const r = ae.run(generateSampleProperties({ ...base, fromFrame: 0, toFrame: 3, properties: [
      { layer: 'ESCENA_FINAL_FORM', path: ['Position'] },
      { label: 'giro', comp: 'PRE_TIERRA_TUT', layer: 'Land', path: ['Form', 'tc Form-0013'], timeOffset: 55 },
      { layer: 'CON_MASCARA', path: 'Masks > Mask 1 > Mask Path' }
    ] }));
    assert.equal(r.path, '/tmp/x/medida.json');
    assert.equal(r.frames, 4);
    assert.equal(r.projectChanged, false);
    const doc = JSON.parse(ae.written['/tmp/x/medida.json']);
    assert.deepEqual(doc.frames, [0, 1, 2, 3]);
    assert.equal(doc.series[0].values[1][0], Math.round((10 / 30 + 0.123456) * 1e4) / 1e4);
    assert.equal(doc.series[1].label, 'giro');
    assert.equal(doc.series[1].values[0], 55 * 6);
    assert.equal(doc.series[1].matchName, 'tc Form-0013');
    assert.deepEqual(doc.series[2].values[0].vertices, [[0, 0], [10, 0], [10, 10]]);
    assert.equal(r.series[2].first, '3 vertices');
  });

  it('reads layer attributes: active per frame, the others once', () => {
    const ae = fakeAE();
    const r = ae.run(generateSampleProperties({ ...base, start: 0.4, end: 0.6, properties: [
      { layer: 'CON_MASCARA', attribute: 'active' },
      { layer: 'ESCENA_FINAL_FORM', attribute: 'startTime' }
    ] }));
    const doc = JSON.parse(ae.written[r.path]);
    assert.deepEqual(doc.frames, [12, 13, 14, 15, 16, 17, 18]);
    assert.deepEqual(doc.series[0].values, [false, false, false, true, true, true, true]);
    assert.equal(doc.series[1].value, 55.1733);
    assert.equal(doc.series[1].values, undefined);
  });

  it('evaluates an expression on a temporary layer, removes it and says the project changed', () => {
    const ae = fakeAE();
    const before = ae.inner.layersArr.slice();
    const r = ae.run(generateSampleProperties({ ...base, fromFrame: 0, toFrame: 2, properties: [
      { label: 'madrid', comp: 'PRE_TIERRA_TUT', expression: 'thisComp.layer("ESPANA").toComp([0,0,0])', dimensions: 2 },
      { label: 'mal', comp: 'PRE_TIERRA_TUT', expression: 'broken' },
      { label: 'capa_por_numero', comp: 'PRE_TIERRA_TUT', layer: 2, attribute: 'enabled' }
    ] }));
    assert.deepEqual(ae.inner.layersArr, before);
    assert.equal(r.projectChanged, true);
    const doc = JSON.parse(ae.written[r.path]);
    assert.deepEqual(doc.series[0].values[1], [Math.round(100 / 30 * 1e4) / 1e4, 50, 0]);
    assert.match(doc.series[1].error, /broken is not defined/);
    assert.equal(doc.series[1].values, undefined);
    assert.equal(doc.series[2].layer, 'CAMARA_FORM');
  });

  it('keeps going when one entry is wrong, and says which', () => {
    const ae = fakeAE();
    const r = ae.run(generateSampleProperties({ ...base, fromFrame: 0, toFrame: 0, properties: [
      { layer: 'NO_EXISTE', path: ['Position'] },
      { layer: 'Land', comp: 'PRE_TIERRA_TUT', path: ['Form'] },
      { layer: 'ESCENA_FINAL_FORM', path: ['Position'] }
    ] }));
    assert.match(r.series[0].error, /Layer not found/);
    assert.match(r.series[1].error, /is a group/);
    assert.ok(r.series[2].first);
  });

  it('never writes over a file', () => {
    const ae = fakeAE({ existing: ['/tmp/x/medida.json', '/tmp/x/medida_2.json'] });
    const r = ae.run(generateSampleProperties({ ...base, fromFrame: 0, toFrame: 0, properties: [{ layer: 1, path: ['Position'] }] }));
    assert.equal(r.path, '/tmp/x/medida_3.json');
    assert.equal(ae.written['/tmp/x/medida.json'], '{}');
  });

  it('does nothing while AE renders', () => {
    const ae = fakeAE({ rendering: true });
    assert.throws(() => ae.run(generateSampleProperties({ ...base, properties: [{ layer: 1, path: ['Position'] }] })), /rendering/);
    assert.deepEqual(Object.keys(ae.written), []);
  });

  it('uses the work area without a span, and cuts at the end of the comp', () => {
    const ae = fakeAE();
    let r = ae.run(generateSampleProperties({ ...base, properties: [{ layer: 1, path: ['Position'] }] }));
    assert.equal(r.fromFrame, 0); assert.equal(r.toFrame, 29);
    r = ae.run(generateSampleProperties({ ...base, fromFrame: 290, toFrame: 400, step: 5, properties: [{ layer: 1, path: ['Position'] }] }));
    assert.equal(r.toFrame, 295); assert.equal(r.frames, 2);
  });

  it('refuses a malformed request before sending anything', () => {
    assert.throws(() => normalizeSampleEntries([]));
    assert.throws(() => normalizeSampleEntries([{ layer: 'a', path: ['x'], expression: 'y' }]), /exactly one/);
    assert.throws(() => normalizeSampleEntries([{ path: ['x'] }]), /layer is needed/);
    assert.throws(() => normalizeSampleEntries([{ layer: 'a', attribute: 'opacity' as any }]));
    assert.throws(() => generateSampleProperties({ properties: [{ layer: 1, path: 'x' }], fromFrame: 5 }), /toFrame/);
    assert.throws(() => generateSampleProperties({ properties: [{ layer: 1, path: 'x' }], fromFrame: 0, toFrame: 2, start: 0, end: 1 }), /not both/);
    assert.throws(() => generateSampleProperties({ properties: [{ layer: 1, path: 'x' }], step: 0 }), /step/);
  });
});
