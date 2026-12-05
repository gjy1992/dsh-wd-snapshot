/**
 * dsh-wd-snapshot — 工作目录外部修改检测。
 *
 * 机制（全部为宿主既有能力，不引入 @deepseek-ai/* 静态依赖）：
 *  - `ctx.on('session/event', ...)` 收到 `turn/end` 时，采集会话 cwd 的
 *    path → {mtimeMs, size} 快照并落盘（只 stat/readdir，从不读文件内容）。
 *  - 下一回合第一个 `agent/pre-step` 时与上一份快照对比，得到 modified / added /
 *    deleted；有差异就注入一条模型可见的上下文消息。
 *  - 注入走 `agent/pre-step` 瀑布返回的 `{kind:'enter', messages}`：这一步的消息
 *    随模型请求一起发出，因此落在「用户消息之后、模型第一个回复之前」。
 *    （旧的 `agent.inject()` 走 next-step inbox，而 `session/event` 是同步
 *    观察通道、不等异步扫描，结果消息只能落到下一步——即第一个回复之后。）
 *
 * 纯提示：不注册任何工具、不包裹任何工具调用。
 *
 * @module @gjy1992/dsh-wd-snapshot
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

  // turn/end 采集基线：session/event 是同步观察通道，异步扫描必须在这里起头，
  // 但它不等我们，所以**不能**在这一层注入（否则落到下一步）。
  const dispose = typeof ctx.on === 'function' ? ctx.on('session/event', handler) : undefined;

  // 注入点：agent/pre-step 是串行瀑布，返回的 messages 随本步一起进模型请求，
  // 因此落在「用户消息之后、模型第一个回复之前」。
  const disposePreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', (payload, next) => hooks.handlePreStep(payload, next))
    : undefined;

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (typeof dispose === 'function') dispose();
      if (typeof disposePreStep === 'function') disposePreStep();
    }, 'dsh-wd-snapshot: session/event + agent/pre-step');
  }

  const handle = { enabled: true, config: resolved, hooks };
  Object.defineProperty(ctx, '__wdSnapshot', { value: handle, configurable: true, enumerable: false });
  return handle;
}
