/**
 * AC3：turn/end 建基线、下一回合人类消息后注入、无差异零注入，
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
const human = text => ({ type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } });

/** 替身宿主：记录 session/event 注册与 agent.inject 调用。 */
function host(fs, { config } = {}) {
  const order = [];
  const inbox = [];
  const agentCache = new Map();
  const agents = {
    get(sessionId) {
      if (agentCache.has(sessionId)) return agentCache.get(sessionId);
      const agent = {
        id: sessionId,
        calls: [],
        inject(message) {
          this.calls.push('inject');
          order.push('inject');
          inbox.push(message);
        },
      };
      agentCache.set(sessionId, agent);
      return agent;
    },
  };
  const ctx = {
    on(event) {
      order.push('on:' + event);
      return () => {};
    },
    get(service) {
      return service === 'agents' ? agents : undefined;
    },
    effect() {},
  };
  const hooks = createSnapshotHooks({ ctx, config: resolveConfig(config), fs, homeDir: HOME, now: () => 1000 });
  return { ctx, hooks, order, inbox, session: { id: 's-1', header: { cwd: '/work' } } };
}

test('turn/end 采集基线，下一回合人类消息报出外部修改并注入一条消息', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.png': { mtimeMs: 1, size: 2 } });
  const h = host(fs);

  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  assert.equal(h.inbox.length, 0, 'turn/end 不注入');

  fs.touch('b.png', { mtimeMs: 55 });
  await h.hooks.handleSessionEvent(h.session, human('看看 b.png'));

  assert.equal(h.inbox.length, 1);
  const text = h.inbox[0].content[0].text;
  assert.match(text, /b\.png/);
  assert.match(text, /必须(先)?重新读取/);
  assert.equal(h.inbox[0].role, 'user', '沿用宿主的上下文通道（user 角色）');
  assert.equal(h.inbox[0].source.kind, 'wd-snapshot', '但不是人类消息，source.kind 表明这是插件上下文');
  assert.equal(h.inbox[0].source.form, 'notice');
});

test('无差异时零注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  await h.hooks.handleSessionEvent(h.session, human('没改东西'));
  assert.equal(h.inbox.length, 0);
});

test('没有基线的首次回合不注入，但会建立基线', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, human('第一句'));
  assert.equal(h.inbox.length, 0);
  const baseline = await h.hooks.store.baselineFor('s-1', '/work');
  assert.ok(baseline, '首次运行必须落一份基线');
});

test('注入是插件上下文：source.kind=wd-snapshot 的消息再进来不会再触发注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  await h.hooks.handleSessionEvent(h.session, human('改一下 a.txt'));
  assert.equal(h.inbox.length, 1);

  // 这条 notice 会被记录成 user/message 事件再投递回来
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: h.inbox[0] });
  assert.equal(h.inbox.length, 1, '带 wd-snapshot 来源的消息不得触发注入');
});

test('框架注入的上下文（agent-instructions / effort-directive 等）不触发注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });

  for (const kind of ['agent-instructions', 'runtime-context', 'skill-catalog', 'effort-directive']) {
    await h.hooks.handleSessionEvent(h.session, {
      type: 'user/message',
      data: { content: [{ type: 'text', text: '<system-reminder>' + kind }], source: { kind } },
    });
  }
  assert.equal(h.inbox.length, 0, '框架上下文不得触发注入');

  await h.hooks.handleSessionEvent(h.session, human('我回来了'));
  assert.equal(h.inbox.length, 1, '人类消息必须触发一次注入');
});

test('基线只在 turn/end 更新：同一轮内再次说话会重复报告同一条差异', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 5 });
  await h.hooks.handleSessionEvent(h.session, human('第一次'));
  await h.hooks.handleSessionEvent(h.session, human('第二次'));
  assert.equal(h.inbox.length, 2, 'turn/end 之前基线不变，所以仍会报（契约约定的时点）');

  // turn/end 之后基线刷新，同样的改动不再报
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 2 } });
  await h.hooks.handleSessionEvent(h.session, human('第三次'));
  assert.equal(h.inbox.length, 2, 'turn/end 刷新基线后不得重复报告');
});

test('injectContext=false 时只采集不注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs, { config: { injectContext: false } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  await h.hooks.handleSessionEvent(h.session, human('hi'));
  assert.equal(h.inbox.length, 0);
});

test('超出每组上限时正文出现「等 N 个」', async () => {
  const fs = createFakeFs({});
  const h = host(fs, { config: { maxPerGroup: 2 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  for (let i = 0; i < 5; i += 1) fs.touch('n' + i + '.txt', { mtimeMs: 5, size: 1 });
  await h.hooks.handleSessionEvent(h.session, human('看看'));
  assert.equal(h.inbox.length, 1);
  assert.match(h.inbox[0].content[0].text, /等 3 个/);
});

test('renderContext 在无差异时返回空串', () => {
  assert.equal(renderContext({ hasChanges: false }), '');
});
