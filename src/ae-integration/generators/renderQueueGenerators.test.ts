import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { generateRenderAudio, generateRenderPreview, generatePurgeCache, validateSpan, sanitizeBaseName } from './renderQueueGenerators.js';
import { isProbeDir, pruneProbeDir } from '../probeDir.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { generateReopenProject } from './projectGenerators.js';
import { generateAddLayers, toSeconds } from './maskGenerators.js';
import { generateRenderFrame } from './compositionGenerators.js';

/** The generated ExtendScript must at least parse as JavaScript. */
function parses(script: string): void {
  // eslint-disable-next-line no-new-func
  new Function(script);
}

describe('validateSpan', () => {
  it('accepts no span (work area) and a forward span', () => {
    validateSpan({});
    validateSpan({ start: 0, end: 2.5 });
  });
  it('refuses half a span, a backwards one and a negative start', () => {
    assert.throws(() => validateSpan({ start: 1 }));
    assert.throws(() => validateSpan({ end: 1 }));
    assert.throws(() => validateSpan({ start: 3, end: 2 }));
    assert.throws(() => validateSpan({ start: -1, end: 2 }));
  });
});

describe('sanitizeBaseName', () => {
  it('keeps a basename only, without folders or extension', () => {
    assert.equal(sanitizeBaseName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeBaseName('prueba 1.aif'), 'prueba_1');
    assert.equal(sanitizeBaseName('..hidden'), 'hidden');
  });
});

describe('render_audio', () => {
  const s = generateRenderAudio({ compName: 'SECUENCIA', start: 1, end: 3, outputDir: '/tmp/x' });
  it('parses', () => parses(s));
  it('does nothing while the queue is rendering, before touching the queue', () => {
    assert.ok(s.indexOf('if (rq.rendering)') < s.indexOf('rq.items.add'));
  });
  it('unmarks the user items, renders, removes its item and marks them again in finally', () => {
    const unmark = s.indexOf('__marked[__m].render = false');
    const render = s.indexOf('rq.render()');
    const fin = s.indexOf('} finally {');
    const remove = s.indexOf('__rqi.remove()');
    const remark = s.indexOf('__marked[__r].render = true');
    assert.ok(unmark > 0 && unmark < render && render < fin && fin < remove && remove < remark);
  });
  it('never writes over an existing file', () => {
    assert.match(s, /if \(!__real\.exists\) \{ __out = __real; break; \}/);
    assert.match(s, /\.aif/);
  });
  it('uses the work area when no span is given', () => {
    assert.match(generateRenderAudio({ compId: 5 }), /comp\.workAreaStart/);
  });
  it('refuses half a span at generation time', () => {
    assert.throws(() => generateRenderAudio({ compId: 5, start: 2 }));
  });
});

describe('render_preview', () => {
  it('parses and needs a span', () => {
    parses(generateRenderPreview({ compName: 'A', start: 0, end: 2, resolution: 'half' }));
    assert.throws(() => generateRenderPreview({ compName: 'A' } as any));
  });
  it('writes an mp4', () => {
    assert.match(generateRenderPreview({ compName: 'A', start: 0, end: 2 }), /\.mp4/);
  });
});

describe('reopen_project', () => {
  const s = generateReopenProject();
  it('parses', () => parses(s));
  it('refuses unsaved changes before closing, and never saves', () => {
    assert.ok(s.indexOf('app.project.dirty) {') < s.indexOf('app.project.close('));
    assert.ok(s.indexOf('SAVE_CHANGES') === s.indexOf('DO_NOT_SAVE_CHANGES') + 'DO_NOT_'.length);
    assert.doesNotMatch(s, /\.save\(/);
  });
});

describe('add_layers start time', () => {
  it('reads startTime, start and numeric strings', () => {
    assert.equal(toSeconds('2.5'), 2.5);
    assert.equal(toSeconds(3), 3);
    assert.equal(toSeconds(undefined), null);
    assert.equal(toSeconds('x'), null);
    const s = generateAddLayers({ compName: 'A', layers: [
      { itemName: 'a', name: 'uno', startTime: 4 },
      { itemName: 'b', name: 'dos', start: '1.5' },
      { itemName: 'c', name: 'tres' }
    ] });
    parses(s);
    assert.match(s, /layer\.startTime = 4;/);
    assert.match(s, /layer\.startTime = 1\.5;/);
    assert.equal((s.match(/layer\.startTime =/g) || []).length, 2);
  });
});

describe('render_frame', () => {
  it('waits for a file of stable size', () => {
    const s = generateRenderFrame({ compName: 'A', time: 1 });
    parses(s);
    assert.match(s, /check\.length === lastSize/);
  });
});

describe('purge_cache', () => {
  it('parses, refuses while rendering and never saves', () => {
    const s = generatePurgeCache({});
    parses(s);
    assert.ok(s.indexOf('renderQueue.rendering') < s.indexOf('app.purge('));
    assert.doesNotMatch(s, /\.save\(|\.close\(/);
    assert.doesNotMatch(generatePurgeCache({ disk: false }), /executeCommand/);
  });
});

describe('probe folder', () => {
  it('knows the default folder however it is spelled', () => {
    assert.equal(isProbeDir(undefined), true);
    assert.equal(isProbeDir('~/Desktop/ae-mcp-pruebas'), true);
    assert.equal(isProbeDir(path.join(os.homedir(), 'Desktop', 'ae-mcp-pruebas') + '/'), true);
    assert.equal(isProbeDir('~/Desktop/ae_probe'), false);
  });
  it('deletes only old render files at the top level', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const dir = path.join(home, 'Desktop', 'ae-mcp-pruebas');
      fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
      const old = Date.now() / 1000 - 10 * 24 * 3600;
      for (const n of ['viejo.png', 'viejo.aif', 'viejo.txt', 'sub/viejo.png']) {
        fs.writeFileSync(path.join(dir, n), 'x');
        fs.utimesSync(path.join(dir, n), old, old);
      }
      fs.writeFileSync(path.join(dir, 'nuevo.mp4'), 'x');
      const r = pruneProbeDir();
      assert.equal(r.deleted, 2);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['nuevo.mp4', 'sub', 'viejo.txt']);
      assert.ok(fs.existsSync(path.join(dir, 'sub', 'viejo.png')));
    } finally {
      process.env.HOME = prevHome;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
