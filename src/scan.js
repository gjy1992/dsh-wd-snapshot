/**
 * 工作目录快照采集。
 *
 * 契约（AC1）：只 stat / readdir，**从不打开文件内容**。实现上所有文件系统访问
 * 都走注入的 \`fs\` 对象，且只调用 \`readdir\` 与 \`lstat\` 两个方法——测试用只实现
 * 这两个方法的替身即可从结构上证明没有读内容。
 *
 * 契约（AC4）：命中 \`ignoreDirs\` 的目录整棵剪掉；记录数达到 \`maxFiles\` 立刻停止
 * 并标记 \`incomplete: true\`（不排序后抽样，避免结果随采样策略漂移）。
 *
 * @module @gjy1992/dsh-wd-snapshot/scan
 */

const POSIX_SEP = /\\/g;

/** 统一成 posix 风格相对路径，便于跨平台比较与展示。 */
export function toPosix(p) {
  return p.replace(POSIX_SEP, '/');
}

/**
 * 把一条忽略规则编译成匹配器。
 *
 * 规则语法只有两种，够用且不会误伤：
 *  - 不含 \`*\` / \`?\` 时按目录名精确匹配（忽略大小写）；
 *  - 含通配符时按 glob 匹配：\`*\` 匹配任意串、\`?\` 匹配单个字符，
 *    因此 \`.*\` 表示「所有以 . 开头的目录」，\`test-*\` 表示 \`test-1\`/\`test-build\` 等。
 *
 * 刻意不支持正则语法：配置里写 \`.\`、\`+\`、\`(\` 不会被当成元字符，
 * 避免配置变成代码。
 * @param {string} pattern
 * @returns {(name: string) => boolean}
 */
export function compileIgnorePattern(pattern) {
  const raw = String(pattern);
  const lowered = raw.toLowerCase();
  if (!raw.includes('*') && !raw.includes('?')) {
    return name => name.toLowerCase() === lowered;
  }
  const escaped = lowered.replace(/[.+^$(){}|[\]\\]/g, '\\$&');
  const source = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  const re = new RegExp('^' + source + '$');
  return name => re.test(name.toLowerCase());
}

/**
 * 该目录名是否命中任意一条忽略规则。
 * @param {string} name
 * @param {readonly string[]} ignoreDirs - 规则串（精确名或 glob）。
 * @returns {boolean}
 */
export function isIgnoredDir(name, ignoreDirs) {
  return ignoreDirs.some(pattern => compileIgnorePattern(pattern)(name));
}

/**
 * 递归采集一棵目录树。
 * @param {object} options
 * @param {string} options.cwd - 绝对工作目录。
 * @param {object} options.fs - 需要 \`readdir(path, {withFileTypes:true})\` 与 \`lstat(path)\`。
 * @param {readonly string[]} options.ignoreDirs - 剪枝规则。
 * @param {number} options.maxFiles - 记录上限。
 * @param {number} [options.now] - 采集时间戳。
 * @returns {Promise<{cwd: string, capturedAt: number, incomplete: boolean, files: Record<string, {mtimeMs: number, size: number}>}>}
 */
export async function scanTree({ cwd, fs, ignoreDirs, maxFiles, now = Date.now() }) {
  /** @type {Record<string, {mtimeMs: number, size: number}>} */
  const files = {};
  let count = 0;
  let incomplete = false;

  /** 深度优先、按名字排序的遍历，保证同一棵树产出稳定顺序。 */
  async function walk(absDir, relDir) {
    if (incomplete) return;
    let entries;
    try {
      entries = await fs.readdir(absDir, { withFileTypes: true });
    } catch {
      // 目录在扫描期间消失或不可读：跳过，不让一次采集整体失败。
      return;
    }
    entries = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (incomplete) return;
      const rel = relDir === '' ? entry.name : relDir + '/' + entry.name;
      if (entry.isDirectory()) {
        if (isIgnoredDir(entry.name, ignoreDirs)) continue;
        await walk(absDir + '/' + entry.name, rel);
        continue;
      }
      if (!entry.isFile()) continue; // 符号链接、socket 等一律不记
      if (count >= maxFiles) {
        incomplete = true;
        return;
      }
      let info;
      try {
        info = await fs.lstat(absDir + '/' + entry.name);
      } catch {
        continue;
      }
      files[toPosix(rel)] = { mtimeMs: Number(info.mtimeMs), size: Number(info.size) };
      count += 1;
    }
  }

  await walk(cwd, '');
  return { cwd, capturedAt: now, incomplete, files };
}
