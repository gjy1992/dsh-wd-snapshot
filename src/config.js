/**
 * 配置解析。唯一真值来源是 cordis 组合里插件行的 \`config:\`，
 * 这里只负责合并默认值、做类型收敛，并把明显写错的输入转成可用值。
 *
 * @module @gjy1992/dsh-wd-snapshot/config
 */

/**
 * 默认忽略的目录规则。
 *
 * \`.*\` 是通配符规则：所有以 . 开头的目录（.git / .vscode / .codegraph /
 * .dsh-code-index …）整棵跳过。想改成只忽略特定点目录，把它从本列表移除、
 * 再写上具体名字即可。
 */
export const DEFAULT_IGNORE_DIRS = Object.freeze([
  '.*',
  '.git',
  'node_modules',
  'dist',
  'build',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.cache',
  '.dsh',
  '.dsh-code-index',
]);

export const CONFIG_DEFAULTS = Object.freeze({
  /** 关掉后插件仍加载但不做任何事。 */
  enabled: true,
  /** 扫描时整棵剪掉的目录规则：精确目录名，或含 * / ? 的 glob。 */
  ignoreDirs: DEFAULT_IGNORE_DIRS,
  /** 单份快照最多记录的路径数，超出即截断并标记 incomplete。 */
  maxFiles: 20000,
  /** 注入文本里每组最多列出的条数。 */
  maxPerGroup: 20,
  /** 每会话基线的存放目录；相对路径落在 dsh home 下。 */
  storageDir: 'storages/wd-snapshot',
  /** 关掉后只采集不注入（用于排障）。 */
  injectContext: true,
});

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * 合并默认值与用户配置。
 * @param {object | undefined} config - 组合行给出的 config。
 * @returns {typeof CONFIG_DEFAULTS} 归一化后的配置。
 */
export function resolveConfig(config) {
  const raw = config ?? {};
  const ignoreDirs = Array.isArray(raw.ignoreDirs)
    ? raw.ignoreDirs.map(entry => String(entry)).filter(entry => entry !== '')
    : CONFIG_DEFAULTS.ignoreDirs;
  return {
    enabled: raw.enabled !== false,
    ignoreDirs,
    maxFiles: positiveInt(raw.maxFiles, CONFIG_DEFAULTS.maxFiles),
    maxPerGroup: positiveInt(raw.maxPerGroup, CONFIG_DEFAULTS.maxPerGroup),
    storageDir: typeof raw.storageDir === 'string' && raw.storageDir.trim() !== ''
      ? raw.storageDir.trim()
      : CONFIG_DEFAULTS.storageDir,
    injectContext: raw.injectContext !== false,
  };
}
