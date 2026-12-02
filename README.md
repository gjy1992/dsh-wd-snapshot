# dsh-wd-snapshot

在 **每个 turn 结束**时记录当前工作目录的文件快照（路径 → mtime + size），
**下一回合用户输入后**对比，一旦发现文件被外部改过，就注入一条上下文消息，
点名具体文件并要求「改动前必须重新读取」。

## 为什么需要它

dsh 自带的 `edit` 有护栏，但很多文件是 python / js 脚本生成的（office 文档、
图片、数据集等），AI 完全不知道磁盘上的内容已经变了。它会基于旧记忆直接覆盖，
而这类覆盖往往不可挽回。

这个插件不拦截任何工具，只做一件事：把「你已经看不到真实内容了」这件事，
在模型动手之前明确告诉它。

## 安装

```bash
# 作为 profile bundle 接入（插件行由 cordis.patch.yml 插入）
dsh plugin add @gjy1992/dsh-wd-snapshot
```

或者手工在 profile 的 `cordis.patch.yml` 里加一行：

```yaml
- insert:
    - id: wd-snapshot
      name: '@gjy1992/dsh-wd-snapshot'
      config:
        maxPerGroup: 20
```

## 工作方式

1. `session/event` 收到 `turn/end` → 递归扫描会话 cwd，记录
   `path → { mtimeMs, size }`，按会话落到
   `$DSH_HOME/storages/wd-snapshot/<sessionId>.json`。**只 stat / readdir，从不读文件内容。**
2. 收到下一回合的 `user/message` → 重新扫描并与该会话基线对比，得到
   修改 / 新增 / 删除三类差异。
3. 有差异 → `agent.inject(message)` 投递一条模型可见的上下文消息。该投递走
   next-step inbox 且不唤醒驱动，所以在空闲时挂起，等下一次用户消息唤醒驱动后、
   模型请求之前被取用——顺序天然是「用户消息之后」。
4. 无差异 → 什么都不做。

## 配置

全部选项走 cordis 组合里插件行的 `config:`，默认值如下（见 `cordis.patch.yml`）：

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关掉后插件仍加载但完全惰性。 |
| `ignoreDotDirs` | `true` | 以 `.` 开头的目录一律跳过（`.git`、`.vscode`、`.codegraph`、`.dsh-code-index` 等）；设 `false` 则一并扫描。 |
| `ignoreDirs` | `.git`, `node_modules`, `dist`, `build`, `.venv`, `venv`, `__pycache__`, `.next`, `.cache`, `.dsh`, `.dsh-code-index` | 按目录名精确匹配（忽略大小写），命中即整棵剪掉；非点目录靠它覆盖。 |
| `maxFiles` | `20000` | 单份快照记录的路径数上限；超出立刻停止采集并标记 `incomplete`。 |
| `maxPerGroup` | `20` | 注入正文里每组最多列出的条数，其余写成「等 N 个」。 |
| `storageDir` | `storages/wd-snapshot` | 每会话基线的目录；相对路径落在 `$DSH_HOME` 下，也接受绝对路径。 |
| `injectContext` | `true` | 关掉后只采集基线、不注入（排障用）。 |

`$DSH_HOME` 缺省为 `~/.dsh`，可用环境变量覆盖。

## 局限（请先读这一段）

- **只在 turn/end 拍快照**：插件比较的是同一会话相邻两次 `turn/end` 之间的变化。
- **回合进行中的外部修改不会被提示**：AI 正在干活时被改的文件，会在该回合结束时
  进入新基线，于是永远不产生告警。
- **mtime + size 可能漏检**：同一时间戳粒度内的等长改写（内容变了、mtime 与
  size 都没变）无法被发现。需要内容级保证时应改用哈希方案。
- **不做硬拦截**：插件不拦截、不阻断任何工具调用，也不修改工具参数或结果。它是
  提示，不是护栏——模型读不读这条提示，最终取决于模型。
- 采集被 `maxFiles` 截断时，本次的「删除」、上次的「新增」会整体放弃并注明，
  避免把「没扫到」误报成「被删了」。

## 开发

```bash
node scripts/smoke-load.mjs   # 用替身 ctx 跑一遍入口
node --test                   # 全部单元测试
```

设计依据（宿主 API 的核实记录）见 [docs/api-notes.md](docs/api-notes.md)。