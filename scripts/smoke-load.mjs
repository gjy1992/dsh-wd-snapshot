#!/usr/bin/env node
/**
 * 最小加载冒烟：用一个替身 ctx 执行插件入口，确认
 *  1. package.json 的 main 能被导入；
 *  2. apply(ctx, config) 不抛错、且只用到了替身提供的能力；
 *  3. 配置解析把组合行的 config 合并进来。
 *
 * 这里刻意不引入任何 @deepseek-ai/* 包——第三方 bundle 解析不到它们。
 */
import { apply, name, inject, CONFIG_DEFAULTS } from '../src/index.js';

const registrations = [];
const ctx = {
  on(event, handler) {
    registrations.push({ kind: 'on', event, handler });
    return () => {};
  },
  effect(fn, label) {
    registrations.push({ kind: 'effect', label });
    fn();
    return () => {};
  },
  get(service) {
    registrations.push({ kind: 'get', service });
    return undefined;
  },
};

apply(ctx, { maxPerGroup: 5 });
const state = ctx.__wdSnapshot;
if (state === undefined) throw new Error('apply() did not record plugin state');
if (state.config.maxPerGroup !== 5) throw new Error('config override was not applied: ' + state.config.maxPerGroup);
if (state.config.maxFiles !== CONFIG_DEFAULTS.maxFiles) throw new Error('default maxFiles was lost');

console.log('plugin loaded');
console.log('plugin id: ' + name);
console.log('inject list: ' + JSON.stringify(inject));
console.log('registrations: ' + JSON.stringify(registrations.map(r => r.kind + ':' + (r.event ?? r.service ?? r.label))));
