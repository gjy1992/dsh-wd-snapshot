/**
 * 内存文件系统替身。
 *
 * 目的不只是「不碰真实磁盘」，而是从**结构上**证明扫描器没有读文件内容：
 * `readdir` / `lstat` 与内容读写的调用次数分别计数，扫描相关的断言可以直接
 * 检查 `contentReads === 0`。
 */
import path from 'node:path';

const toPosix = p => p.replace(/\\/g, '/');

/**
 * @param {Record<string, {mtimeMs?: number, size?: number, content?: string}>} tree
 *   键为 posix 相对路径；目录自动从键推导。
 */
export function createFakeFs(tree = {}) {
  /** @type {Map<string, {mtimeMs: number, size: number, content: string}>} */
  const files = new Map();
  const dirs = new Set(['']);
  for (const [rel, value] of Object.entries(tree)) {
    const p = toPosix(rel);
    const content = value.content ?? 'x'.repeat(value.size ?? 1);
    files.set(p, {
      mtimeMs: value.mtimeMs ?? 1_600_000_000_000,
      size: value.size ?? content.length,
      content,
    });
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }

  const calls = { readdir: 0, lstat: 0, contentReads: 0, contentWrites: 0, mkdir: [], renames: [] };

  /**
   * 虚拟根固定为 /work：树里的键都相对 /work。
   * /work 之外的绝对路径（例如 home 下的快照文件）落进 '@' 命名空间，
   * 这样扫描 /work 时看不到它们——否则快照文件会把自己扫进快照。
   */
  const abs = p => {
    const posix = toPosix(p);
    if (posix === '/work' || posix.startsWith('/work/')) return posix.replace(/^\/work\/?/, '');
    return '@' + posix.replace(/^\/+/, '');
  };

  return {
    calls,
    files,
    async readdir(directory) {
      calls.readdir += 1;
      const target = abs(directory);
      if (!dirs.has(target)) {
        const error = new Error('ENOENT: ' + directory);
        error.code = 'ENOENT';
        throw error;
      }
      const prefix = target === '' ? '' : target + '/';
      const seen = new Map();
      for (const dir of dirs) {
        if (dir === target || !dir.startsWith(prefix)) continue;
        const rest = dir.slice(prefix.length);
        if (rest === '' || rest.includes('/') || rest.startsWith('@')) continue;
        seen.set(rest, 'dir');
      }
      for (const file of files.keys()) {
        if (!file.startsWith(prefix)) continue;
        const rest = file.slice(prefix.length);
        if (rest === '' || rest.includes('/') || rest.startsWith('@')) continue;
        seen.set(rest, 'file');
      }
      return [...seen.entries()]
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .map(([name, kind]) => ({
          name,
          isDirectory: () => kind === 'dir',
          isFile: () => kind === 'file',
        }));
    },
    async lstat(target) {
      calls.lstat += 1;
      const p = abs(target);
      const entry = files.get(p);
      if (entry === undefined) {
        const error = new Error('ENOENT: ' + target);
        error.code = 'ENOENT';
        throw error;
      }
      return { mtimeMs: entry.mtimeMs, size: entry.size, isFile: () => true, isDirectory: () => false };
    },
    async readFile(target) {
      calls.contentReads += 1;
      const entry = files.get(abs(target));
      if (entry === undefined) throw new Error('ENOENT: ' + target);
      return entry.content;
    },
    async writeFile(target, data) {
      calls.contentWrites += 1;
      const p = abs(target);
      files.set(p, { mtimeMs: Date.now(), size: String(data).length, content: String(data) });
      const parts = p.split('/');
      for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
    },
    async mkdir(target) {
      calls.mkdir.push(abs(target));
      const p = abs(target);
      const parts = p.split('/');
      for (let i = 1; i <= parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
    },
    async rename(from, to) {
      const src = files.get(abs(from));
      if (src === undefined) throw new Error('ENOENT: ' + from);
      files.delete(abs(from));
      files.set(abs(to), src);
      calls.renames.push([abs(from), abs(to)]);
    },
    /** 供断言：某个路径当前内容。 */
    contentOf(rel) {
      return files.get(toPosix(rel))?.content;
    },
    /** 直接改一个文件的 mtime/size，模拟外部修改。 */
    touch(rel, { mtimeMs, size, content } = {}) {
      const p = toPosix(rel);
      const entry = files.get(p);
      if (entry === undefined) {
        const nextContent = content ?? 'x';
        files.set(p, { mtimeMs: mtimeMs ?? Date.now(), size: size ?? nextContent.length, content: nextContent });
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
        return;
      }
      if (mtimeMs !== undefined) entry.mtimeMs = mtimeMs;
      if (size !== undefined) entry.size = size;
      if (content !== undefined) entry.content = content;
    },
    remove(rel) {
      files.delete(toPosix(rel));
    },
    pathFor: rel => path.posix.join('/work', rel),
  };
}
