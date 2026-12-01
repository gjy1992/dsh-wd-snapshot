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
import { renderContext, summarize, NOTICE_BANNER } from './render.js';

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
  /**
   * 本轮是否已经比对过。
   *
   * 注入的是一条 role=user 的消息，它本身会以 `user/message` 事件再进来；如果不设闸，
   * 就会「比对 → 注入 → 又被当成用户消息 → 再比对 → 再注入」地回声自激。
   * 闸门在 turn/end 采集基线时打开，本轮第一次真正的用户消息用掉它。
   */
  let comparedThisTurn = false;
  /** 串行化，避免同一会话的采集与比对交错。 */
  let queue = Promise.resolve();

  const cwdOf = session => session?.header?.cwd ?? process.cwd();

  /**
   * 判断这条 user/message 是不是插件自己刚注入的 notice。
   * @param {object | undefined} message - 事件里的 UserMessage。
   * @returns {boolean}
   */
  function isOwnNotice(message) {
    const summary = message?.source?.summary;
    if (typeof summary === 'string' && summary.startsWith('工作目录变化')) return true;
    const blocks = Array.isArray(message?.content) ? message.content : [];
    return blocks.some(block => typeof block?.text === 'string' && block.text.startsWith(NOTICE_BANNER));
  }

  /**
   * 是否是真正的人类输入。框架注入的上下文都带 source.kind（且多为 form），
   * 人类消息的 source 是 { kind: 'user' } 且没有 form。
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
    const snapshot = await scan({ cwd: cwdOf(session), fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles, now: now() });
    await store.save(session.id, snapshot);
  }

  async function compareAndInject(session) {
    if (!config.injectContext) return;
    const cwd = cwdOf(session);
    const current = await scan({ cwd, fs, ignoreDirs: config.ignoreDirs, maxFiles: config.maxFiles, now: now() });
    const baseline = await store.baselineFor(session.id, cwd);
    if (baseline === undefined) {
      // 首次运行：没有基线就没有「外部修改」可谈，但仍要建立基线。
      await store.save(session.id, current);
      return;
    }
    const diff = diffSnapshots(baseline, current, { maxPerGroup: config.maxPerGroup });
    // 关键：比对完立刻把当前状态存成新基线。基线推进不依赖 turn/end——
    // 那个事件的粒度（每步 / 仅中断）在不同构建里并不一致，靠它会让同一条 diff 反复报告。
    await store.save(session.id, current);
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
      if (event?.type === 'turn/start') {
        // 新回合开始：为本轮重新打开比对闸门。注意闸门不能挂在 turn/end 上——
        // 这个构建里 turn/end 是「每个 step 结束」都会发的，挂在它上面等于每步重开一次。
        comparedThisTurn = false;
        return queue;
      }
      if (event?.type === 'turn/end') {
        // 步骤/整轮结束：刷新基线（turn/end 粒度可能细到每步，刷新总是安全的）。
        return enqueue(() => capture(session));
      }
      if (event?.type === 'user/message') {
        // 回声防护：插件自己注入的 notice 会以 user/message 事件回来，必须忽略。
        if (isOwnNotice(event?.data)) return queue;
        // 框架自己也会往同一条通道里投上下文（agent-instructions / runtime-context /
        // skill-catalog / effort-directive …），它们同样以 user/message 到达。只有真正
        // 的人类输入才算「下一回合用户输入」，才允许消耗本轮的比对闸门。
        if (!isHumanPrompt(event?.data)) return queue;
        // 一轮之内只比对一次：后续步骤里的 user 消息不再重复注入。
        if (comparedThisTurn) return queue;
        return enqueue(async () => {
          comparedThisTurn = true;
          await compareAndInject(session);
        });
      }
      return queue;
    },
  };
}