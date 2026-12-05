/**
 * 挂点：turn/end 采集基线；agent/pre-step 在**模型请求之前**对比并注入。
 *
 * 时序依据（见 dsh-session / dsh-agent-loop / dsh-agent 的 README）：
 *  - `ctx.on('session/event', (session, event))` 是**同步、fire-and-forget** 的观察
 *    通道：监听器返回的 Promise 不会被等。所以在这一层做异步扫描再
 *    `agent.inject()`，消息只能落进**下一步**的 inbox——表现就是「LLM 第一段回复
 *    之后才出现」。
 *  - `agent/pre-step` 是**串行瀑布**：返回的 `PreStepDecision` 就是这一步的
 *    准入结果，`{kind:'enter', messages}` 里的消息会随本步一起进模型请求。
 *    在这里 await 扫描，就真正落在「用户消息之后、模型请求之前」。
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
 * @returns {{handleSessionEvent: Function, handlePreStep: Function, store: object, injected: object[], errors: Error[]}}
 */
export function createSnapshotHooks({ ctx, config, fs, homeDir, now = Date.now, scan = scanTree }) {
  const store = createStateStore({ homeDir, storageDir: config.storageDir, fs });
  const injected = [];
  const errors = [];
  /** 已经为本回合注入过的 turn，避免同一步多监听器/重试重复注入。 */
  const injectedTurns = new Set();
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

  async function capture(session) {
    const snapshot = await scan({ cwd: cwdOf(session), fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles, now: now() });
    await store.save(session.id, snapshot);
  }

  /**
   * 与基线对比；有外部修改时返回一条模型可见的上下文消息，否则 undefined。
   * @param {object} session
   * @returns {Promise<object | undefined>}
   */
  async function buildNotice(session) {
    if (!config.injectContext) return undefined;
    const cwd = cwdOf(session);
    const baseline = await store.baselineFor(session.id, cwd);
    if (baseline === undefined) {
      // 首次运行：没有基线就没有「外部修改」可谈，只建立基线。
      await store.save(session.id, await scan({ cwd, fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles, now: now() }));
      return undefined;
    }
    const current = await scan({ cwd, fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles, now: now() });
    const diff = diffSnapshots(baseline, current, { maxPerGroup: config.maxPerGroup });
    if (!diff.hasChanges) return undefined;
    const text = renderContext(diff);
    injected.push({ sessionId: session.id, text, diff });
    return {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      // 自定义 kind：这条是插件注入的上下文，不是人类输入。与宿主内置的
      // 'agent-instructions' 同属「user 角色承载的上下文」，靠 source.kind 区分。
      source: { kind: 'wd-snapshot', form: 'notice', summary: summarize(diff) },
    };
  }

  function enqueue(task) {
    const run = queue.then(task).catch(error => {
      errors.push(error);
      return undefined;
    });
    queue = run;
    return run;
  }

  return {
    store,
    injected,
    errors,
    /** session/event 通道：只用来在 turn/end 采集基线。 */
    handleSessionEvent(session, event) {
      if (event?.type === 'turn/end') {
        // 整轮结束：记录基线。基线只在 turn/end 更新，这是契约要求的时点。
        return enqueue(() => capture(session).then(() => undefined));
      }
      return queue;
    },
    /**
     * agent/pre-step 瀑布：本回合第一步、且这一步确实带着人类输入时，把外部修改
     * 通知挂进这一步的消息——模型请求还没发出，所以模型第一条回复就看到它。
     *
     * @param {object} payload - `{ agent, messages, turn, step, ... }`。
     * @param {() => Promise<object>} next - 下游瀑布（返回 PreStepDecision）。
     * @returns {Promise<object>} 准入决定。
     */
    async handlePreStep(payload, next) {
      const decision = await next();
      // 上游已经否决这一步：什么都不做（连扫描都不发起）。
      if (decision === null || typeof decision !== 'object' || decision.kind !== 'enter') return decision;
      try {
        if (!config.injectContext) return decision;
        const session = payload?.agent?.session;
        if (session === undefined || session === null) return decision;
        // 只在本回合第一步注入；工具续步（step > 1）不再重复报告。
        if (payload?.step !== 1) return decision;
        const incoming = Array.isArray(payload.messages) ? payload.messages : [];
        if (!incoming.some(isHumanPrompt)) return decision;
        const key = session.id + ':' + String(payload?.turn ?? '');
        if (injectedTurns.has(key)) return decision;
        const message = await enqueue(() => buildNotice(session));
        if (message === undefined) return decision;
        injectedTurns.add(key);
        const messages = Array.isArray(decision.messages) ? decision.messages : incoming;
        return { ...decision, messages: [...messages, message] };
      } catch (error) {
        // 兜底：扫描/渲染失败绝不能让这一轮对话走不下去。
        errors.push(error);
        return decision;
      }
    },
  };
}
