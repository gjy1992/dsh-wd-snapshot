/**
 * session/event 接线：turn/end 采集基线，下一回合用户输入后对比并注入。
 *
 * 时序依据 docs/api-notes.md：
 *  - `ctx.on('session/event', (session, event))` 由 dsh-session 发布；
 *  - `agent.inject(msg)` 把消息投进 next-step inbox 且**不唤醒驱动**——空闲时
 *    挂起，等下一次用户消息唤醒驱动后，在模型请求之前的 step 边界被取用。
 *
 * @module @gjy1992/dsh-wd-snapshot/hooks
 */
import { randomUUID } from 'node:crypto';
import { scanTree } from './scan.js';
import { createStateStore } from './state.js';
import { diffSnapshots } from './diff.js';
import { renderContext, summarize } from './render.js';

/**
 * @param {object} options
 * @param {object} options.ctx - 宿主上下文（只需 get；有 on 时由 index 接线）。
 * @param {object} options.config - 归一化配置。
 * @param {object} options.fs - 文件系统（readdir/lstat/mkdir/readFile/writeFile/rename）。
 * @param {string} options.homeDir - dsh home。
 * @param {() => number} [options.now]
 * @param {typeof scanTree} [options.scan] - 测试可替换。
 * @returns {{handleSessionEvent: (session: object, event: object) => Promise<void>, store: object, injected: object[], errors: Error[]}}
 */
export function createSnapshotHooks({ ctx, config, fs, homeDir, now = Date.now, scan = scanTree }) {
  const store = createStateStore({ homeDir, storageDir: config.storageDir, fs });
  const injected = [];
  const errors = [];
  /** 串行化，避免同一会话的采集与比对交错。 */
  let queue = Promise.resolve();

  const cwdOf = session => session?.header?.cwd ?? process.cwd();

  /**
   * 是否是真正的人类输入。
   *
   * 这条通道上还有别的生产者：框架的 agent-instructions / runtime-context /
   * skill-catalog / effort-directive，以及本插件自己的 notice（source.kind='wd-snapshot'）。
   * 它们都以 `user/message` 到达，只有 `{ kind: 'user' }` 且无 form 的是人类输入。
   * @param {object | undefined} message
   * @returns {boolean}
   */
  function isHumanPrompt(message) {
    const source = message?.source;
    if (source === undefined) return true; // 裸消息（测试或老数据）
    return source.kind === 'user' && source.form === undefined;
  }

  function agentFor(sessionId) {
    const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
    if (agents === undefined || typeof agents?.get !== 'function') return undefined;
    return agents.get(sessionId);
  }

  async function capture(session) {
    const snapshot = await scan({ cwd: cwdOf(session), fs, ignoreDirs: config.ignoreDirs, ignoreDotDirs: config.ignoreDotDirs, maxFiles: config.maxFiles, now: now() });
    await store.save(session.id, snapshot);
  }

  async function compareAndInject(session) {
    if (!config.injectContext) return;
    const cwd = cwdOf(session);
    const baseline = await store.baselineFor(session.id, cwd);
    if (baseline === undefined) {
      // 首次运行：没有基线就没有「外部修改」可谈，只建立基线。
      await store.save(session.id, await scan({ cwd, fs, ignoreDirs: config.ignoreDirs, ignoreDotDirs: config.ignoreDotDirs, maxFiles: config.maxFiles, now: now() }));
      return;
    }
    const current = await scan({ cwd, fs, ignoreDirs: config.ignoreDirs, ignoreDotDirs: config.ignoreDotDirs, maxFiles: config.maxFiles, now: now() });
    const diff = diffSnapshots(baseline, current, { maxPerGroup: config.maxPerGroup });
    if (!diff.hasChanges) return;
    const agent = agentFor(session.id);
    if (agent === undefined || typeof agent.inject !== 'function') return;
    const text = renderContext(diff);
    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      // 自定义 kind：这条是插件注入的上下文，不是人类输入。与宿主内置的
      // 'agent-instructions' 同属「user 角色承载的上下文」，靠 source.kind 区分。
      source: { kind: 'wd-snapshot', form: 'notice', summary: summarize(diff) },
    };
    agent.inject(message);
    injected.push({ sessionId: session.id, text, diff });
  }

  function enqueue(task) {
    queue = queue.then(task).catch(error => {
      errors.push(error);
    });
    return queue;
  }

  return {
    store,
    injected,
    errors,
    /** 供测试与 index 复用的入口。 */
    handleSessionEvent(session, event) {
      if (event?.type === 'turn/end') {
        // 整轮结束：记录基线。基线只在 turn/end 更新，这是契约要求的时点。
        return enqueue(() => capture(session));
      }
      if (event?.type === 'user/message') {
        // 只有人类输入才是「下一回合用户输入」；框架上下文与本插件自己的 notice
        // （source.kind='wd-snapshot'）都走同一条通道，必须排除。
        if (!isHumanPrompt(event?.data)) return queue;
        return enqueue(() => compareAndInject(session));
      }
      return queue;
    },
  };
}