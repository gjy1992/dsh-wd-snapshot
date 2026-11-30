/**
 * AC2：修改 / 新增 / 删除三类差异 + 每组 20 条上限。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { diffSnapshots } from '../src/diff.js';
import { renderContext } from '../src/render.js';

const snap = (files, incomplete = false) => ({ files, incomplete });

test('三类差异各自归位', () => {
  const prev = snap({
    'same.txt': { mtimeMs: 1, size: 1 },
    'touch.txt': { mtimeMs: 1, size: 1 },
    'resize.txt': { mtimeMs: 1, size: 1 },
    'gone.txt': { mtimeMs: 1, size: 1 },
  });
  const next = snap({
    'same.txt': { mtimeMs: 1, size: 1 },
    'touch.txt': { mtimeMs: 2, size: 1 },
    'resize.txt': { mtimeMs: 1, size: 9 },
    'fresh.txt': { mtimeMs: 5, size: 1 },
  });
  const d = diffSnapshots(prev, next);
  assert.deepEqual(d.modified.paths, ['resize.txt', 'touch.txt']);
  assert.deepEqual(d.added.paths, ['fresh.txt']);
  assert.deepEqual(d.deleted.paths, ['gone.txt']);
  assert.equal(d.hasChanges, true);
});

test('无差异时三类都空且 hasChanges 为 false', () => {
  const s = snap({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const d = diffSnapshots(s, snap({ 'a.txt': { mtimeMs: 1, size: 1 } }));
  assert.deepEqual(d.modified.paths, []);
  assert.deepEqual(d.added.paths, []);
  assert.deepEqual(d.deleted.paths, []);
  assert.equal(d.hasChanges, false);
});

test('每组超过 20 条时截断并给出 overflow 计数', () => {
  const prev = snap({});
  const nextFiles = {};
  for (let i = 0; i < 25; i += 1) nextFiles['new' + String(i).padStart(2, '0') + '.txt'] = { mtimeMs: 1, size: 1 };
  const d = diffSnapshots(prev, snap(nextFiles));
  assert.equal(d.added.shown.length, 20);
  assert.equal(d.added.overflow, 5);
  assert.equal(d.added.paths.length, 25);
});

test('maxPerGroup 可配置', () => {
  const prev = snap({});
  const next = snap({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.txt': { mtimeMs: 1, size: 1 } });
  const d = diffSnapshots(prev, next, { maxPerGroup: 1 });
  assert.equal(d.added.shown.length, 1);
  assert.equal(d.added.overflow, 1);
});

test('本次快照不完整时不把未采集到的文件误判为删除', () => {
  const prev = snap({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.txt': { mtimeMs: 1, size: 1 } });
  const next = snap({ 'a.txt': { mtimeMs: 1, size: 1 } }, true);
  const d = diffSnapshots(prev, next);
  assert.deepEqual(d.deleted.paths, []);
  assert.deepEqual(d.suppressed, ['deleted']);
});

test('上次快照不完整时新增不可信，整体放弃新增类别', () => {
  const prev = snap({ 'a.txt': { mtimeMs: 1, size: 1 } }, true);
  const next = snap({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.txt': { mtimeMs: 1, size: 1 } });
  const d = diffSnapshots(prev, next);
  assert.deepEqual(d.added.paths, []);
  assert.deepEqual(d.suppressed, ['added']);
});

test('差异输出按路径稳定排序', () => {
  const prev = snap({ 'z.txt': { mtimeMs: 1, size: 1 }, 'a.txt': { mtimeMs: 1, size: 1 } });
  const next = snap({ 'z.txt': { mtimeMs: 2, size: 1 }, 'a.txt': { mtimeMs: 2, size: 1 } });
  assert.deepEqual(diffSnapshots(prev, next).modified.paths, ['a.txt', 'z.txt']);
});
test('25 个变更路径：恰好列 20 条，且渲染正文含「等 5 个」（AC2 原文措辞）', () => {
  const prevFiles = {};
  const nextFiles = {};
  for (let i = 0; i < 25; i += 1) {
    const name = 'doc' + String(i).padStart(2, '0') + '.xlsx';
    prevFiles[name] = { mtimeMs: 1, size: 10 };
    nextFiles[name] = { mtimeMs: 2, size: 10 };
  }
  const diff = diffSnapshots({ files: prevFiles }, { files: nextFiles });
  assert.equal(diff.modified.paths.length, 25);
  assert.equal(diff.modified.shown.length, 20);
  assert.equal(diff.modified.overflow, 5);

  const body = renderContext(diff);
  assert.match(body, /等 5 个/);
  assert.equal(body.split('\n').filter(line => line.startsWith('- doc')).length, 20, '正文只列 20 条路径');
});
// 基线标记：2026-11-30 触发客观检查重采（无逻辑变更）
