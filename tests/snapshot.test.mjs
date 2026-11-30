/**
 * AC1：turn/end 采集 + 只记 mtime/size + 按会话持久化。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { scanTree } from '../src/scan.js';
import { snapshotPath, readSnapshot, writeSnapshot, safeSessionFileName } from '../src/store.js';

const CWD = '/work';
const IGNORE = ['node_modules'];

function tree() {
  return {
    'report.docx': { mtimeMs: 1000, size: 11 },
    'img/logo.png': { mtimeMs: 2000, size: 22 },
    'node_modules/left-pad/index.js': { mtimeMs: 3000, size: 33 },
  };
}

test('快照记录 path → {mtimeMs, size}，且目录被展开', async () => {
  const fs = createFakeFs(tree());
  const snap = await scanTree({ cwd: CWD, fs, ignoreDirs: IGNORE, maxFiles: 100, now: 4242 });
  assert.deepEqual(Object.keys(snap.files).sort(), ['img/logo.png', 'report.docx']);
  assert.deepEqual(snap.files['report.docx'], { mtimeMs: 1000, size: 11 });
  assert.equal(snap.capturedAt, 4242);
  assert.equal(snap.incomplete, false);
  assert.equal(snap.cwd, CWD);
});

test('采集过程从不读取文件内容', async () => {
  const fs = createFakeFs(tree());
  await scanTree({ cwd: CWD, fs, ignoreDirs: IGNORE, maxFiles: 100 });
  assert.equal(fs.calls.contentReads, 0, '扫描不得调用 readFile');
  assert.equal(fs.calls.contentWrites, 0, '扫描不得写文件');
  assert.ok(fs.calls.lstat > 0 && fs.calls.readdir > 0);
});

test('快照按会话落盘、可读回，且写入是原子的', async () => {
  const fs = createFakeFs(tree());
  const snap = await scanTree({ cwd: CWD, fs, ignoreDirs: IGNORE, maxFiles: 100 });
  const file = snapshotPath({ homeDir: '/home/me', storageDir: 'storages/wd-snapshot', sessionId: 's-1' });
  assert.equal(file, path.join('/home/me', 'storages/wd-snapshot', 's-1.json'));

  await writeSnapshot(file, snap, fs);
  assert.equal(fs.calls.renames.length, 1, '写快照必须 tmp + rename');
  assert.ok(fs.calls.mkdir.length > 0);

  const restored = await readSnapshot(file, fs);
  assert.deepEqual(restored.files, snap.files);
});

test('损坏或缺失的快照读回 undefined，而不是抛错', async () => {
  const fs = createFakeFs({});
  assert.equal(await readSnapshot('/home/me/nope.json', fs), undefined);
  await fs.writeFile('/home/me/storages/broken.json', '{ not json');
  assert.equal(await readSnapshot('/home/me/storages/broken.json', fs), undefined);
});

test('会话 id 里的路径字符被中和', () => {
  assert.equal(safeSessionFileName('../../etc/passwd'), '.._.._etc_passwd.json');
  assert.equal(safeSessionFileName('a/b c:d'), 'a_b_c_d.json');
});
// 基线标记：2026-11-30 触发客观检查重采（无逻辑变更）
