/**
 * 每会话基线状态层。
 *
 * 契约（AC5）：一个会话一份基线，两个会话在同一目录下互不覆盖；进程重启后从
 * 磁盘读回既有基线（而不是重建空基线）；cwd 变了视为换了一个工作目录，旧基线
 * 不再参与对比。
 *
 * @module @rayfalling/dsh-wd-snapshot/state
 */
import { snapshotPath, readSnapshot, writeSnapshot } from './store.js';

/**
 * 建一个状态层。内存只做缓存，磁盘才是跨重启的真值。
 * @param {object} options
 * @param {string} options.homeDir - dsh home。
 * @param {string} options.storageDir - 配置里的目录。
 * @param {object} options.fs - 需要 mkdir/readFile/writeFile/rename。
 * @returns {{baselineFor: (sessionId: string, cwd: string) => Promise<object | undefined>, save: (sessionId: string, snapshot: object) => Promise<string>, fileOf: (sessionId: string) => string, cachedCount: () => number}}
 */
export function createStateStore({ homeDir, storageDir, fs }) {
  /** @type {Map<string, object | null>} null 表示「已确认没有基线」 */
  const cache = new Map();

  const fileOf = sessionId => snapshotPath({ homeDir, storageDir, sessionId });

  return {
    fileOf,
    cachedCount: () => cache.size,

    /**
     * 取该会话在给定 cwd 下可用的基线。
     * @param {string} sessionId
     * @param {string} cwd - 当前工作目录。
     * @returns {Promise<object | undefined>} 没有基线或 cwd 不匹配时 undefined。
     */
    async baselineFor(sessionId, cwd) {
      let entry = cache.get(sessionId);
      if (entry === undefined) {
        entry = (await readSnapshot(fileOf(sessionId), fs)) ?? null;
        cache.set(sessionId, entry);
      }
      if (entry === null) return undefined;
      if (entry.cwd !== cwd) return undefined; // 换了工作目录：不拿旧目录的清单对比
      return entry;
    },

    /**
     * 保存新基线并更新缓存。
     * @param {string} sessionId
     * @param {object} snapshot
     * @returns {Promise<string>} 落盘路径。
     */
    async save(sessionId, snapshot) {
      const file = fileOf(sessionId);
      await writeSnapshot(file, snapshot, fs);
      cache.set(sessionId, snapshot);
      return file;
    },
  };
}
