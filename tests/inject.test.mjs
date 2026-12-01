/**
 * AC3：turn/end 建基线、下一回合用户消息后注入、无差异零注入、注入位置在用户消息之后。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFs } from './helpers/fake-fs.mjs';
import { createSnapshotHooks } from '../src/hooks.js';
import { resolveConfig } from '../src/config.js';
import { renderContext, NOTICE_BANNER } from '../src/render.js';

const HOME = '/home/me';

/** 替身宿主：记录 session/event 注册与 agent.inject 调用顺序。 */
function host(fs, { config } = {}) {
  const order = [];
  const inbox = [];
  /** 每个 sessionId 固定一个替身 agent，否则每次 get 都新建对象，调用记录会丢失。 */
  const agentCache = new Map();
  const agents = {
    get(sessionId) {
      if (agentCache.has(sessionId)) return agentCache.get(sessionId);
      const agent = {
        id: sessionId,
        /** 记录是哪个投递方法被用了：inject=next-step 不唤醒；followup/steer 会唤醒驱动。 */
        calls: [],
        inject(message) {
          this.calls.push('inject');
          order.push('inject');
          inbox.push(message);
        },
        followup(message) {
          this.calls.push('followup');
          order.push('followup');
          inbox.push(message);
        },
        steer(message) {
          this.calls.push('steer');
          order.push('steer');
          inbox.push(message);
        },
      };
      agentCache.set(sessionId, agent);
      return agent;
    },
  };
  const ctx = {
    on(event, handler) {
      order.push('on:' + event);
      return () => order.push('off:' + event);
    },
    get(service) {
      return service === 'agents' ? agents : undefined;
    },
    effect() {},
  };
  const hooks = createSnapshotHooks({ ctx, config: resolveConfig(config), fs, homeDir: HOME, now: () => 1000 });
  return { ctx, hooks, order, inbox, session: { id: 's-1', header: { cwd: '/work' } } };
}

test('turn/end 采集基线，下一次 user/message 报出外部修改并注入一条消息', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 }, 'b.png': { mtimeMs: 1, size: 2 } });
  const h = host(fs);

  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  assert.equal(h.inbox.length, 0, 'turn/end 不注入');

  fs.touch('b.png', { mtimeMs: 55 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });

  assert.equal(h.inbox.length, 1);
  const text = h.inbox[0].content[0].text;
  assert.match(text, /b\.png/);
  assert.match(text, /必须重新读取|必须先重新读取|改动这些文件之前必须先重新读取/);
  assert.equal(h.inbox[0].role, 'user');
  assert.equal(h.inbox[0].source.kind, 'wd-snapshot', '注入的是插件上下文，不是人类输入');
  assert.equal(h.inbox[0].source.form, 'notice');
});

test('无差异时零注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });
  assert.equal(h.inbox.length, 0);
});

test('没有基线的首次回合不注入（无法判断外部修改）', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });
  assert.equal(h.inbox.length, 0);
});

test('注入消息下标严格大于触发它的 user/message 下标', async () => {
  const fs = createFakeFs({ 'gone.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.remove('gone.txt');
  fs.touch('fresh.txt', { mtimeMs: 2, size: 4 });

  // 在同一个 order 序列里记录事件到达与注入发生的先后：两者共用一条时间线。
  h.order.push('event:user/message');
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });

  assert.equal(h.inbox.length, 1, '有差异时必须注入恰好一条');
  const eventIndex = h.order.indexOf('event:user/message');
  const injectIndex = h.order.indexOf('inject');
  assert.ok(eventIndex >= 0 && injectIndex >= 0, '时间线必须同时包含事件与注入');
  assert.ok(injectIndex > eventIndex, '注入下标 ' + injectIndex + ' 必须严格大于 user/message 下标 ' + eventIndex);

  const text = h.inbox[0].content[0].text;
  assert.match(text, /fresh\.txt/);
  assert.match(text, /gone\.txt/);
});

test('injectContext=false 时只采集不注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs, { config: { injectContext: false } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });
  assert.equal(h.inbox.length, 0);
});

test('超出每组上限时正文出现「等 N 个」', async () => {
  const fs = createFakeFs({});
  const h = host(fs, { config: { maxPerGroup: 2 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  for (let i = 0; i < 5; i += 1) fs.touch('n' + i + '.txt', { mtimeMs: 5, size: 1 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });
  assert.equal(h.inbox.length, 1);
  assert.match(h.inbox[0].content[0].text, /等 3 个/);
});

test('renderContext 在无差异时返回空串', () => {
  assert.equal(renderContext({ hasChanges: false }), '');
});
test('宿主侧时序：只走 inject（next-step 且不唤醒），绝不用会立即开新回合的 followup/steer', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 7 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message' });

  assert.equal(h.inbox.length, 1);
  const agent = h.ctx.get('agents').get('s-1');
  assert.deepEqual(agent.calls, ['inject'], '只能调用 inject，否则会自行开新回合或抢先于用户消息');
  assert.equal(h.inbox[0].role, 'user');
  assert.equal(h.inbox[0].source.form, 'notice');
  assert.ok(String(h.inbox[0].source.summary).length <= 120, 'summary 受 120 字符上限约束');
});
test('回声防护：插件自己注入的 notice 再作为 user/message 回来时不再触发注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { id: 'u1', role: 'user', content: [{ type: 'text', text: '改一下 a.txt' }], source: { kind: 'user' } } });
  assert.equal(h.inbox.length, 1, '真实用户消息触发一次注入');

  // 模拟自己的 notice 被记录成 user/message 后再次投递进来
  const own = h.inbox[0];
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: own });
  assert.equal(h.inbox.length, 1, '自己的 notice 不得引发第二次注入');
});

test('一轮之内只比对一次：同一轮里的多次 user/message 不会重复注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 5 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: '开始了' }] } });
  assert.equal(h.inbox.length, 1);

  fs.touch('b.txt', { mtimeMs: 6, size: 3 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: '继续' }] } });
  assert.equal(h.inbox.length, 1, '同一轮不得再注入');

  // 基线已在比对后推进：即使没有 turn/end，同一条 diff 也不会再报第二次
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/start', data: { turn: 2 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: '再说话' }] } });
  // 第 3 步里被闸门挡下的 b.txt 变化，属于「下一轮才报告」——这一次应当报出来
  assert.equal(h.inbox.length, 2, '上一轮被闸门挡下的变化应在新回合报告');

  // 同一轮里再来一次 turn/end（这个构建每步都会发），闸门不得被重开
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 2 } });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: '同一步又说话' }] } });
  assert.equal(h.inbox.length, 2, 'turn/end 不得重开闸门');

  // 真正的新回合 + 新的变化
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/start', data: { turn: 3 } });
  fs.touch('c.txt', { mtimeMs: 7, size: 4 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: '新一轮' }] } });
  assert.equal(h.inbox.length, 3, '新的一轮应当重新注入');
});

test('NOTICE_BANNER 出现在注入正文的首行', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 3 });
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }] } });
  assert.ok(h.inbox[0].content[0].text.startsWith(NOTICE_BANNER));
});
test('框架注入的上下文（agent-instructions 等）不消耗本轮闸门、也不触发注入', async () => {
  const fs = createFakeFs({ 'a.txt': { mtimeMs: 1, size: 1 } });
  const h = host(fs);
  await h.hooks.handleSessionEvent(h.session, { type: 'turn/end', data: { turn: 1 } });
  fs.touch('a.txt', { mtimeMs: 9 });

  // 先来一串框架上下文（真实日志里每轮 6~7 条）
  for (const kind of ['agent-instructions', 'runtime-context', 'skill-catalog', 'effort-directive']) {
    await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: {
      content: [{ type: 'text', text: '<system-reminder>' + kind }],
      source: { kind, form: 'notice' },
    } });
  }
  assert.equal(h.inbox.length, 0, '框架上下文不得触发注入');

  // 真正的人类消息仍然要能触发
  await h.hooks.handleSessionEvent(h.session, { type: 'user/message', data: {
    content: [{ type: 'text', text: '我回来了' }],
    source: { kind: 'user' },
  } });
  assert.equal(h.inbox.length, 1, '人类消息必须触发一次注入，闸门不能被框架上下文吃掉');
});