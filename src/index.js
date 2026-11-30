/**
 * dsh-wd-snapshot — 工作目录外部修改检测。
 *
 * 机制（全部为宿主既有能力，不引入 @deepseek-ai/* 静态依赖）：
 *  - `ctx.on('session/event', ...)` 收到 `turn/end` 时，采集会话 cwd 的
 *    path → {mtimeMs, size} 快照并落盘（只 stat/readdir，从不读文件内容）。
 *  - 下一回合收到 `user/message` 时与上一份快照对比，得到 modified / added /
 *    deleted；有差异就注入一条模型可见的上下文消息。
 *  - 注入走 `ctx.get('agents').get(sessionId).inject(message)`：next-step inbox、
 *    不唤醒驱动，因此落在「用户消息之后、模型请求之前」。
 *
 * 纯提示：不注册任何工具、不包裹任何工具调用。
 *
 * @module @rayfalling/dsh-wd-snapshot
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveConfig, CONFIG_DEFAULTS } from './config.js';
import { createSnapshotHooks } from './hooks.js';

export const name = 'dsh-wd-snapshot';

/** 全部服务惰性读取，不写进 inject，避免缺少服务的 profile 卡在 PENDING。 */
export const inject = [];

export { CONFIG_DEFAULTS };

/** dsh home：优先 DSH_HOME，退回 ~/.dsh。 */
export function resolveHomeDir(env = process.env) {
  const fromEnv = env?.DSH_HOME;
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : path.join(os.homedir(), '.dsh');
}

/**
 * 装载插件。
 * @param {object} ctx - 宿主插件上下文。
 * @param {object} [config] - cordis 组合里该插件行的 config。
 * @returns {object} 供测试与排障用的句柄。
 */
export function apply(ctx, config) {
  const resolved = resolveConfig(config);
  if (!resolved.enabled) return { enabled: false };

  const hooks = createSnapshotHooks({ ctx, config: resolved, fs, homeDir: resolveHomeDir() });
  const handler = (session, event) => {
    void hooks.handleSessionEvent(session, event);
  };

  const dispose = typeof ctx.on === 'function' ? ctx.on('session/event', handler) : undefined;
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (typeof dispose === 'function') dispose();
    }, 'dsh-wd-snapshot: session/event');
  }

  const handle = { enabled: true, config: resolved, hooks };
  Object.defineProperty(ctx, '__wdSnapshot', { value: handle, configurable: true, enumerable: false });
  return handle;
}

// 基线标记：2026-11-30 触发客观检查重采（无逻辑变更）
