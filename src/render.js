/**
 * 注入正文的模板。
 *
 * 契约（AC3）：逐条列出变更文件的相对路径，并给出「改动前必须重新读取」的明确
 * 指令；某组超过上限时用「等 N 个」计数。
 *
 * @module @gjy1992/dsh-wd-snapshot/render
 */

/** 注入正文的首行标记：既用于识别「这是插件自己发的消息」，也是用户看到的抬头。 */
export const NOTICE_BANNER = '[工作目录变化]';

/** 一组最多列多少条时也不整个吞掉路径：保留 shown，溢出写成「等 N 个」。 */
function section(title, group) {
  if (group.paths.length === 0) return [];
  const lines = [title];
  for (const rel of group.shown) lines.push('- ' + rel);
  if (group.overflow > 0) lines.push('- 等 ' + group.overflow + ' 个');
  return lines;
}

/**
 * @param {{modified: object, added: object, deleted: object, suppressed: string[]}} diff
 * @returns {string} 注入正文；无差异时返回空串。
 */
export function renderContext(diff) {
  if (!diff.hasChanges) return '';
  const lines = [
    NOTICE_BANNER + ' 以下文件在你上次看到之后被外部（用户或其他进程）修改过，',
    '你当前对它们内容的记忆已经失效。改动这些文件之前必须先重新读取；',
    '不要基于旧内容直接覆盖。',
    '',
  ];
  lines.push(...section('已修改：', diff.modified));
  lines.push(...section('新增：', diff.added));
  lines.push(...section('已删除：', diff.deleted));
  if (diff.suppressed.includes('added')) lines.push('（本次采集不完整，新增情况未列出）');
  if (diff.suppressed.includes('deleted')) lines.push('（本次采集不完整，删除情况未列出）');
  return lines.join('\n');
}

/** 一行摘要，用于消息 source.summary（上限 120 字符）。 */
export function summarize(diff) {
  const parts = [];
  if (diff.modified.paths.length > 0) parts.push('修改 ' + diff.modified.paths.length);
  if (diff.added.paths.length > 0) parts.push('新增 ' + diff.added.paths.length);
  if (diff.deleted.paths.length > 0) parts.push('删除 ' + diff.deleted.paths.length);
  return ('工作目录变化: ' + parts.join(', ')).slice(0, 120);
}