/**
 * AC5：会话隔离、重启恢复、cwd 切换。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { createStateStore } from '../src/state.js';
import { scanTree } from '../src/scan.js';
import { diffSnapshots } from '../src/diff.js';

const HOME = '/home/me';
const STORAGE = 'storages/wd-snapshot';

async function snapOf(fs, cwd = '/work') {
  return await scanTree({ cwd, fs, ignoreDirs: ['node_modules'], maxFiles: 100 });
}

test('两个会话在同一工作目录下各写一份基线，互不覆盖', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const store = createStateStore({ homeDir: HOME, storageDir: STORAGE, fs });
  await store.save('s-1', await snapOf(fs));
  fs.touch('a.txt', { mtimeMs: 99 });
  await store.save('s-2', await snapOf(fs));

  const files = [...fs.files.keys()].filter(p => p.endsWith('.json')).sort();
  assert.equal(files.length, 2, '每个会话一个文件，实际: ' + files.join(','));
  assert.notEqual(store.fileOf('s-1'), store.fileOf('s-2'));
});

test('重启后从磁盘读回基线，仍能报出差异（不重建空基线）', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.png': { mtimeMs: 1, size: 2 } });
  const before = createStateStore({ homeDir: HOME, storageDir: STORAGE, fs });
  const baseline = await snapOf(fs);
  await before.save('s-1', baseline);

  // 模拟进程重启：全新的状态层，内存缓存为空
  const after = createStateStore({ homeDir: HOME, storageDir: STORAGE, fs });
  assert.equal(after.cachedCount(), 0);
  const restored = await after.baselineFor('s-1', '/work');
  assert.ok(restored, '重启后必须从磁盘拿回基线');
  assert.deepEqual(restored.files, baseline.files);

  fs.touch('b.png', { size: 9999 });
  const d = diffSnapshots(restored, await snapOf(fs));
  assert.deepEqual(d.modified.paths, ['b.png']);
});

test('换工作目录时不拿旧目录的清单对比', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const store = createStateStore({ homeDir: HOME, storageDir: STORAGE, fs });
  await store.save('s-1', await snapOf(fs, '/work'));
  assert.ok(await store.baselineFor('s-1', '/work'));
  assert.equal(await store.baselineFor('s-1', '/other'), undefined);
});

test('没有基线时返回 undefined，而不是抛错', async () => {
  const fs = createFakeFs({});
  const store = createStateStore({ homeDir: HOME, storageDir: STORAGE, fs });
  assert.equal(await store.baselineFor('fresh', '/work'), undefined);
});
// 基线标记：2026-11-30 触发客观检查重采（无逻辑变更）
