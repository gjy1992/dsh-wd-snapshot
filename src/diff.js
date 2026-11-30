/**
 * 两次快照的差异。
 *
 * 契约（AC2）：三类差异 —— 修改（mtimeMs 或 size 变化）、新增（本次有、上次无）、
 * 删除（上次有、本次无）。每组按路径排序后截断到 `maxPerGroup` 条，其余记进
 * `overflow` 计数。
 *
 * 被截断的采集（`incomplete: true`）会污染特定类别：本次不完整则「删除」不可信
 * （没扫到的文件不是被删了），上次不完整则「新增」不可信。这两类在这种情况下
 * 整体放弃，并在 `suppressed` 里说明，绝不把缺失误报成删除。
 *
 * @module @rayfalling/dsh-wd-snapshot/diff
 */

const EMPTY = Object.freeze({});

function group(paths, maxPerGroup) {
  const sorted = [...paths].sort();
  const shown = sorted.slice(0, maxPerGroup);
  return { paths: sorted, shown, overflow: Math.max(0, sorted.length - shown.length) };
}

/**
 * @param {{files?: Record<string, {mtimeMs: number, size: number}>, incomplete?: boolean}} prev
 * @param {{files?: Record<string, {mtimeMs: number, size: number}>, incomplete?: boolean}} next
 * @param {{maxPerGroup?: number}} [options]
 * @returns {{modified: object, added: object, deleted: object, hasChanges: boolean, suppressed: string[]}}
 */
export function diffSnapshots(prev, next, { maxPerGroup = 20 } = {}) {
  const before = prev?.files ?? EMPTY;
  const after = next?.files ?? EMPTY;
  const suppressed = [];

  const modified = [];
  for (const [rel, info] of Object.entries(after)) {
    const old = before[rel];
    if (old === undefined) continue;
    if (old.mtimeMs !== info.mtimeMs || old.size !== info.size) modified.push(rel);
  }

  const added = [];
  if (prev?.incomplete === true) {
    suppressed.push('added');
  } else {
    for (const rel of Object.keys(after)) if (before[rel] === undefined) added.push(rel);
  }

  const deleted = [];
  if (next?.incomplete === true) {
    suppressed.push('deleted');
  } else {
    for (const rel of Object.keys(before)) if (after[rel] === undefined) deleted.push(rel);
  }

  const groups = {
    modified: group(modified, maxPerGroup),
    added: group(added, maxPerGroup),
    deleted: group(deleted, maxPerGroup),
  };
  return {
    ...groups,
    hasChanges: groups.modified.paths.length + groups.added.paths.length + groups.deleted.paths.length > 0,
    suppressed,
  };
}
