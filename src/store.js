/**
 * 每会话基线的持久化。
 *
 * 契约（AC5）：按 sessionId 分文件，一个会话一份基线；读回磁盘上的既有快照而不是
 * 每次都重建空基线。写入用「临时文件 + rename」避免半截 JSON。
 *
 * @module @rayfalling/dsh-wd-snapshot/store
 */
import path from 'node:path';

/** 会话 id 来自宿主，文件名里只留安全字符，避免路径穿越。 */
export function safeSessionFileName(sessionId) {
  const name = String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_');
  return name === '' ? '_' : name + '.json';
}

/**
 * 解析一份快照文件的绝对路径。
 * @param {object} options
 * @param {string} options.homeDir - dsh home。
 * @param {string} options.storageDir - 配置里的相对或绝对目录。
 * @param {string} options.sessionId - 会话 id。
 * @returns {string}
 */
export function snapshotPath({ homeDir, storageDir, sessionId }) {
  const dir = path.isAbsolute(storageDir) ? storageDir : path.join(homeDir, storageDir);
  return path.join(dir, safeSessionFileName(sessionId));
}

/**
 * 读取一份快照；不存在或损坏都返回 undefined（视为首次运行）。
 * @param {string} filePath
 * @param {object} fs - 需要 `readFile(path, 'utf8')`。
 * @returns {Promise<object | undefined>}
 */
export async function readSnapshot(filePath, fs) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object') return undefined;
    if (parsed.files === null || typeof parsed.files !== 'object') return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * 原子写入快照。
 * @param {string} filePath
 * @param {object} snapshot
 * @param {object} fs - 需要 `mkdir`、`writeFile`、`rename`。
 * @returns {Promise<void>}
 */
export async function writeSnapshot(filePath, snapshot, fs) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now();
  await fs.writeFile(tmp, JSON.stringify(snapshot), 'utf8');
  await fs.rename(tmp, filePath);
}
