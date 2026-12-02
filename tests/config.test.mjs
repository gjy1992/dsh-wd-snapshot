/**
 * AC4：默认忽略、配置覆盖、文件数上限与 incomplete 标记。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { scanTree } from '../src/scan.js';
import { resolveConfig, CONFIG_DEFAULTS } from '../src/config.js';

test('默认忽略 .git / node_modules / dist / build / .venv / __pycache__', async () => {
  const fs = createFakeFs({
    'keep.txt': { size: 1 },
    '.git/HEAD': { size: 1 },
    'node_modules/a/index.js': { size: 1 },
    'dist/bundle.js': { size: 1 },
    'build/out.o': { size: 1 },
    '.venv/lib.py': { size: 1 },
    '__pycache__/m.pyc': { size: 1 },
    'src/ok.js': { size: 1 },
  });
  const config = resolveConfig(undefined);
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files).sort(), ['keep.txt', 'src/ok.js']);
});

test('cordis config 覆盖忽略项与上限', async () => {
  const fs = createFakeFs({ 'keep.txt': { size: 1 }, 'vendor/x.js': { size: 1 } });
  const config = resolveConfig({ ignoreDirs: ['vendor'], maxFiles: 1 });
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files), ['keep.txt']);
});

test('超过 maxFiles 时截断并标记 incomplete', async () => {
  const tree = {};
  for (let i = 0; i < 7; i += 1) tree['f' + i + '.txt'] = { size: i + 1 };
  const fs = createFakeFs(tree);
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: [], maxFiles: 3 });
  assert.equal(snap.incomplete, true);
  assert.equal(Object.keys(snap.files).length, 3);
});

test('未超上限时 incomplete 为 false', async () => {
  const fs = createFakeFs({ 'a.txt': { size: 1 } });
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: [], maxFiles: 3 });
  assert.equal(snap.incomplete, false);
});

test('配置归一化：非法值回落到默认值', () => {
  const config = resolveConfig({ maxFiles: 'oops', maxPerGroup: -3, ignoreDirs: [], storageDir: '   ', injectContext: false });
  assert.equal(config.maxFiles, CONFIG_DEFAULTS.maxFiles);
  assert.equal(config.maxPerGroup, CONFIG_DEFAULTS.maxPerGroup);
  // 显式给空数组 = 用户要求「什么都不忽略」，这是有效意图，不应被回落覆盖
  assert.deepEqual(config.ignoreDirs, []);

  assert.equal(config.storageDir, CONFIG_DEFAULTS.storageDir);
  assert.equal(config.injectContext, false);
  assert.equal(config.enabled, true);
  assert.equal(resolveConfig({ enabled: false }).enabled, false);
});
test('dsh 内部工具目录 .dsh-code-index 默认不进快照', async () => {
  const fs = createFakeFs({
    'keep.txt': { size: 1 },
    '.dsh-code-index/42b8e034.json': { size: 2 },
  });
  const config = resolveConfig(undefined);
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files), ['keep.txt']);
});
test('默认规则 .* 让所有点目录整棵跳过（.vscode / .codegraph / .dsh-code-index / .github）', async () => {
  const fs = createFakeFs({
    'keep.txt': { size: 1 },
    '.vscode/settings.json': { size: 2 },
    '.codegraph/graph.bin': { size: 3 },
    '.dsh-code-index/x.json': { size: 4 },
    '.github/workflows/ci.yml': { size: 5 },
    'src/ok.js': { size: 1 },
  });
  const config = resolveConfig(undefined);
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files).sort(), ['keep.txt', 'src/ok.js']);
});

test('用户可以从 ignoreDirs 里去掉 .* 并只忽略指定点目录', async () => {
  const fs = createFakeFs({
    'keep.txt': { size: 1 },
    '.vscode/settings.json': { size: 2 },
    '.codegraph/graph.bin': { size: 3 },
  });
  const config = resolveConfig({ ignoreDirs: ['.vscode', 'node_modules'] });
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files).sort(), ['.codegraph/graph.bin', 'keep.txt']);
});

test('glob 规则：* 与 ? 生效，且非通配符按精确名匹配', async () => {
  const fs = createFakeFs({
    'keep.txt': { size: 1 },
    'test-1/x.js': { size: 2 },
    'test-build/y.js': { size: 3 },
    'testfile/z.js': { size: 4 },
    'tmp1/w.js': { size: 5 },
  });
  const config = resolveConfig({ ignoreDirs: ['test-*', 'tmp?'] });
  const snap = await scanTree({ cwd: '/work', fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles });
  assert.deepEqual(Object.keys(snap.files).sort(), ['keep.txt', 'testfile/z.js']);
});