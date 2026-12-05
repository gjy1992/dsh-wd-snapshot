/**
 * AC3：turn/end 建基线、下一回合第一步 agent/pre-step 注入、无差异零注入，
 * 且注入本身是插件上下文（source.kind='wd-snapshot'）而不是人类消息。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { createSnapshotHooks } from '../src/hooks.js';
import { resolveConfig } from '../src/config.js';
import { renderContext } from '../src/render.js';

const HOME = '/home/me';

/** 人类输入的样子：source.kind === 'user' 且没有 form。 */
const human = text => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } });

/** 替身宿主：只记录 session/event 注册，注入经 pre-step 的返回值观察。 */
function host(fs, { config } = {}) {
  const order = [];
  const ctx = {
    on(event) {
      order.push('on:' + event);
      return () => {};
    },
    get(service) {
      order.push('get:' + service);
      return undefined;
    },
    effect() {},
  };
  const hooks = createSnapshotHooks({ ctx, config: resolveConfig(config), fs, homeDir: HOME, now: () => 1000 });
  const session = { id: 's-1', header: { cwd: '/work' } };
  let turn = 0;
  /**
   * 走一次 agent/pre-step 瀑布。
   * @param {object[]} messages - 进入这一步的消息。
   * @param {{step?: number, turn?: number}} [opts]
   * @returns {Promise<{injected: object[], decision: object, messages: object[]}>}
   */
  async function preStep(messages, opts = {}) {
    const before = hooks.injected.length;
    const decision = await hooks.handlePreStep(
      { agent: { session }, messages, step: opts.step ?? 1, turn: opts.turn ?? (turn += 1) },
      async () => ({ kind: 'enter', messages }),
    );
    return { decision, injected: hooks.injected.slice(before), messages: decision?.messages ?? [] };
  }
  return { ctx, hooks, order, session, preStep };
}

test('turn/end 采集基线，下一回合第一步报出外部修改并注入一条消息', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.png': { mtimeMs: 1, size: 2 } });
  const h = host(fs);

  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  assert.equal(h.hooks.injected.length, 0, 'turn/end 不注入');

  fs.touch('b.png', { mtimeMs: 55 });
  const { messages } = await h.preStep([human('看看 b.png')]);

  assert.equal(messages.length, 2, 'notice 挂在本步消息里，与人类消息一起进模型请求');
  const notice = messages[1];
  const text = notice.content[0].text;
  assert.match(text, /b\.png/);
  assert.match(text, /必须(先)?重新读取/);
  assert.equal(notice.role, 'user', '沿用宿主的上下文通道（user 角色）');
  assert.equal(notice.source.kind, 'wd-snapshot', '但不是人类消息，source.kind 表明这是插件上下文');
  assert.equal(notice.source.form, 'notice');
});

test('工具续步（step > 1）不再重复注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  const first = await h.preStep([human('改一下 a.txt')], { turn: 1, step: 1 });
  assert.equal(first.messages.length, 2);
  const second = await h.preStep([human('改一下 a.txt')], { turn: 1, step: 2 });
  assert.equal(second.messages.length, 1, '续步不得再插一条');
});

test('无差异时零注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  const { messages } = await h.preStep([human('没改东西')]);
  assert.equal(messages.length, 1);
});

test('没有基线的首次回合不注入，但会建立基线', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  const { messages } = await h.preStep([human('第一句')]);
  assert.equal(messages.length, 1);
  const baseline = await h.hooks.store.baselineFor('s-1', '/work');
  assert.ok(baseline, '首次运行必须落一份基线');
});

test('这一步没有人类输入（框架上下文 / 插件自己的 notice）时不注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });

  for (const kind of ['agent-instructions', 'runtime-context', 'skill-catalog', 'effort-directive', 'wd-snapshot']) {
    const { messages } = await h.preStep([{ role: 'user', content: [{ type: 'text', text: '<system-reminder>' + kind }], source: { kind } }]);
    assert.equal(messages.length, 1, kind + ' 不得触发注入');
  }

  const { messages } = await h.preStep([human('我回来了')]);
  assert.equal(messages.length, 2, '人类消息必须触发一次注入');
});

test('上游否决这一步（reject）时既不扫描也不注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  const decision = await h.hooks.handlePreStep(
    { agent: { session: h.session }, messages: [human('hi')], step: 1, turn: 1 },
    async () => ({ kind: 'reject' }),
  );
  assert.deepEqual(decision, { kind: 'reject' });
  assert.equal(h.hooks.injected.length, 0);
});

test('基线只在 turn/end 更新：同一轮内再次说话会重复报告同一条差异', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 5 });
  const one = await h.preStep([human('第一次')], { turn: 1 });
  const two = await h.preStep([human('第二次')], { turn: 2 });
  assert.equal(one.messages.length, 2);
  assert.equal(two.messages.length, 2, 'turn/end 之前基线不变，所以仍会报（契约约定的时点）');

  // turn/end 之后基线刷新，同样的改动不再报
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 2 } });
  const three = await h.preStep([human('第三次')], { turn: 3 });
  assert.equal(three.messages.length, 1, 'turn/end 刷新基线后不得重复报告');
});

test('injectContext=false 时只采集不注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs, { config: { injectContext: false } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  const { messages } = await h.preStep([human('hi')]);
  assert.equal(messages.length, 1);
});

test('超出每组上限时正文出现「等 N 个」', async () => {
  const fs = createFakeFs({});
  const h = host(fs, { config: { maxPerGroup: 2 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  for (let i = 0; i < 5; i += 1) fs.touch('n' + i + '.txt', { mtimeMs: 5, size: 1 });
  const { messages } = await h.preStep([human('看看')]);
  assert.equal(messages.length, 2);
  assert.match(messages[1].content[0].text, /等 3 个/);
});

test('renderContext 在无差异时返回空串', () => {
  assert.equal(renderContext({ hasChanges: false }), '');
});
