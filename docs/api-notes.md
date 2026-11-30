# DSH API 面核实记录（M1）

以下每条都来自本机已安装的 dsh 构建，路径相对
`C:/Users/10326/.dsh/profiles/node_modules/@deepseek-ai/`。

## 1. 插件入口形状

- `@deepseek-ai/dsh-agents-group/src/index.js`、`dsh-jev/src/index.js`：
  `export const name` + `export const inject = [...]` + `export function apply(ctx, config)`。
- 配置由 cordis 组合行的 `config:` 传入（`dsh-jev/src/index.js:37` 的
  `{ ...CONFIG_DEFAULTS, ...(config ?? {}) }`）。
- `dsh-tool-visibility/src/index.js:52` 明确记录：第三方 bundle **不能**依赖
  `@deepseek-ai/*` 从 profile 的 node_modules 解析；因此本插件零静态 dsh 依赖，
  全部走 `ctx.get(...)` / `ctx.on(...)`。

## 2. 会话事件

- 声明：`dsh-session/src/index.d.ts:64`
  `'session/event'(session: Session, event: SessionEvent): void`，`this: Scoped<Session>`。
- 用法样例：`dsh-superagent-gjy/src/app/delivery.ts:34`、
  `dsh-superagent-gjy/src/executor/dsh.ts:563`。
- 事件名在本构建中实际存在：`turn/start`、`step/start`、`turn/end`、
  `agent/inbox/spliced`（`dsh-agent/lib/index.js:99-118` 的 switch）。
- 事件载荷：`turn/end` → `{ turn, reason }`，`turn/start` → `{ turn }`。

## 3. 会话 id 与 cwd

- `Session.id`：`dsh-session/src/index.d.ts:121` `get id(): SessionId`。
- `session.header.cwd?: string`：`dsh-session/src/types.d.ts:69`（「Absolute working
  directory the session was created in (if any)」）。可选，缺省回退 `process.cwd()`。

## 4. 注入上下文（关键）

- 服务：`ctx.agents: AgentRegistry`（`dsh-agent/src/index.d.ts:20`），
  `get(id: SessionId): Agent | undefined`（同文件 :370），`list(): Agent[]`（:384）。
- Agent 方法：`inject(message: UserMessage): void`
  —— `dsh-agent/src/runtime-types.d.ts:214`：
  「Queue model-facing context for the next pre-step without waking the driver.
  A running driver claims it at the nearest later step boundary; idle drivers leave
  it pending until follow-up or steering wakes them.」
  这与「用户输入之后、模型请求之前」的时序完全对上：turn/end 时投入，
  下一次用户消息唤醒驱动后，第一步边界即被取用。
- 运行时实现：`dsh-agent-loop/lib/index.js:812` `inject(input) { this.send(input,
  'next-step', false) }`；`followup` 走 `'next-turn'` + 唤醒，`steer` 走
  `'next-step'` + 唤醒。我们不要唤醒，故用 `inject`。
- 消息形状：`UserMessage`（`dsh-llm/src/message.d.ts:144`）要求
  `{ id, role:'user', content, source }`；`createUserMessage` 只是
  `{ ...input, role:'user', id: randomUUID() }` 再 deepFreeze
  （`dsh-llm/src/message.ts:221-253`），brand 仅编译期存在，因此本插件可以直接
  构造等价普通对象。`source` 取内置 `{ kind:'user', form:'notice', summary }`
  （`MessageSourceMap` 见 `dsh-llm/src/message.d.ts:101`；`notice` 需 `summary`，
  上限 120 字符）。

## 5. 副作用登记

- `ctx.effect(fn, label)` 是插件卸载时回收副作用的正规入口
  （`dsh-jev/src/index.js:56-63` 的用法）。

## 6. 宿主消费点：注入到底在什么时候被模型看到

链路（全部有源码依据）：

1. 插件在 `user/message` 事件里调用 `agent.inject(msg)`。
2. `AgentLoop.inject(input)` → `this.send(input, 'next-step', false)`
   （`dsh-agent-loop/lib/index.js:812`）。第三个参数 `wakeup=false` 是「不唤醒驱动」，
   所以这一步不会自行开启新回合、也不会插到用户消息之前。
3. 驱动被下一次用户消息唤醒后进入 turn；每个 step 开始前的 pre-step 阶段取走
   `next-step` inbox 里的内容，作为该次模型请求的上下文消息（同样的
   `runtime-types.d.ts:214` 描述：「claimed at the nearest later step boundary」）。
4. 因此实际消息顺序是：**用户消息 → 注入的上下文消息 → 模型请求**，而注入消息
   的角色是 `user`、`source.form = 'notice'`（`dsh-llm/src/message.d.ts` 的
   `ContextFormed`），`summary` 受 `CONTEXT_SUMMARY_MAX_CHARS = 120` 约束。

对应用的测试断言：

- `tests/inject.test.mjs`「注入消息下标严格大于触发它的 user/message 下标」：
  事件到达与注入共用一条时间线，比较下标。
- `tests/inject.test.mjs`「宿主侧时序：只走 inject…」：替身 agent 记录被调用的
  投递方法，断言 `calls === ['inject']`——用 `followup`/`steer` 都会唤醒驱动或
  抢到用户消息之前，属于错误实现。

## 尚未核实

- `agent/inbox/spliced` 写入时是否对 inserted 的 UserMessage 做运行时 schema 校验
  （若是，普通对象必须字段齐全）。当前由 `tests/inject.test.mjs` 的替身覆盖形状，
  真实宿主的一次端到端注入仍需在装有本插件的 profile 里人工确认。