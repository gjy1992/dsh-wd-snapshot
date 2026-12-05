/**
 * AC7：纯提示实现——不注册工具、不包裹工具调用、不拦截任何工具。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../src/index.js';

/** 替身宿主：任何对 tools 的访问/注册都会被记下来。 */
function recordingCtx() {
  const touched = [];
  const tools = new Proxy({}, {
    get(_target, key) {
      touched.push('tools.' + String(key));
      return () => {
        touched.push('tools.' + String(key) + '()');
      };
    },
  });
  const ctx = {
    tools,
    on(event) {
      touched.push('on:' + event);
      return () => {};
    },
    get(service) {
      touched.push('get:' + service);
      return undefined;
    },
    effect() {},
  };
  return { ctx, touched };
}

test('加载后没有触及 tools 注册表，也没有挂钩任何工具', () => {
  const { ctx, touched } = recordingCtx();
  apply(ctx, undefined);
  const toolCalls = touched.filter(entry => entry.startsWith('tools.'));
  assert.deepEqual(toolCalls, [], '插件不得访问 ctx.tools');
  assert.ok(touched.includes('on:session/event'), 'turn/end 走 session/event');
  assert.ok(touched.includes('on:agent/pre-step'), '注入只走 agent/pre-step 瀑布');
});

test('源码里没有工具拦截调用', async () => {
  // 以测试文件自身位置定位仓库根，不依赖进程 cwd：采集器的 cwd 未必是仓库根。
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dir = path.join(here, '..', 'src');
  const entries = (await readdir(dir)).filter(entry => entry.endsWith('.js'));
  assert.ok(entries.length > 0);
  const banned = [/ctx\.tools/, /tools\.register/, /tools\.restrict/, /tools\.hook/, /wrapTool/];
  for (const entry of entries) {
    const source = await readFile(path.join(dir, entry), 'utf8');
    for (const pattern of banned) {
      assert.ok(!pattern.test(source), entry + ' 命中禁用模式 ' + pattern);
    }
  }
});

test('插件只导出 name / inject / apply / CONFIG_DEFAULTS，不注册工具', async () => {
  const module = await import('../src/index.js');
  assert.deepEqual(module.inject, []);
  assert.equal(typeof module.apply, 'function');
  assert.equal(module.name, 'dsh-wd-snapshot');
});