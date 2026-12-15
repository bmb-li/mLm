# mLm-agent 集成说明

[mLm-agent](https://gitee.com/Life_C/mLm-agent) 是跑在 App 内嵌 Linux 沙箱里的
零依赖 C 智能体，用来替换原来的 Rust 智能体（zeroclaw）。它只用 libc，产物是
一个约 600 KB 的静态 arm64 二进制。

## 1. 通道：两条管道，没有端口

```
mlm-agent ──stdin (JSON 行)──>  VmModule.startAgentStdio
           <──stdout (JSON 行)──  writeAgentStdin
```

- 进程由 `ProcessBuilder(proot ...)` 拉起，stdin/stdout 是匿名管道；
  stderr 单独写进 `files/vm/logs/agent.log`。
- 每行一个 JSON：`{"v":1,"type":"user","text":...}` 下行，
  `delta` / `tool` / `tool_result` / `done` 上行（见 mLm-agent 的 `docs/协议.md`）。
- **没有端口**：`8889` 那个 TCP 服务是给局域网用的推理接口，和这条通道无关，
  保持原样。

智能体访问模型走的是 `http://127.0.0.1:8889/v1/chat/completions`（loopback），
由 App 写在 `/root/.mlm/agent/config.json` 里；密钥只存在 VM 内部这个文件里。

## 2. 资产从哪来

```sh
./scripts/build-agent.sh      # 交叉编译 + 打包
```

- 用 NDK 的 `aarch64-linux-android21-clang -static` 编出静态 ELF。
  必须是静态的：proot 的 rootfs 里没有 `/system/bin/linker64`，动态 bionic
  二进制跑不起来。
- 产物 `android/app/src/vmAssets/vm/agent.tgz` 内含：
  `mlm-agent`（二进制）、`src/*.c|h`、`Makefile`、`plugins/hello/`。
- 运行时由 `VmModule.installAgentAssets()` 解包到 rootfs 的
  `/root/.mlm/agent`，并补上可执行位（`TarExtractor` 不还原权限）。
- 源码一起下发，是为了让智能体能改自己：VM 里装了 gcc 之后
  `cd /root/.mlm/agent && make && ./mlm-agent --self-build` 即可热替换。

## 3. 启动流程

`ensureAgentRunning(model)`（`src/services/vm/ensureAgent.ts`）：

1. 检查 VM 已安装；
2. 解包资产（幂等）；
3. 生成 `config.json`（endpoint / model / api_key / memory / autonomy）；
   与磁盘上的内容不同时先 `stopVmProcess()`，让新配置生效；
4. `startAgentStdio('/root/.mlm/agent/mlm-agent --stdio')`。

写配置单独抽成了 `writeAgentConfig(model)`：终端页只需要它（REPL 启动时读一次
config.json），不想顺带把 App 的 stdio 进程也拉起来。

调用点：

| 场景 | 位置 |
|---|---|
| 切到智能体模式 | `LlmContext` 的 effect（顺带拉起 8889） |
| VM 页「启动」 | `VmScreen.handleStart` |
| 终端页 agent 会话 | `TerminalScreen`（只 `writeAgentConfig`）+ `buildShellCommand` |

终端页用的是**独立进程**（`--session terminal`），和 App 的 stdio 进程互不干扰；
两边共享的只有 `memory/` 下的长期记忆。

## 4. 客户端

`src/services/agent/mlmAgentClient.ts` 把 stdio 协议包成 App 的 `LlmClient`：

- `start(req, onToken)`
  - 首轮/每轮发 `session_new`（历史由 App 负责，agent 的 transcript 不累积）；
  - 发 `{"type":"user","text":prompt}`，prompt 是 system + 历史 + 新输入压成的文本；
  - `delta` → `onToken({ token, content })`；
  - `tool` / `tool_result` → 追加到 `reasoning_content`，界面显示为
    `⚙ shell` + 缩进输出（复用聊天页的"过程"面板），避免长时间静默；
  - `done` → resolve；`error` → reject；`restart_required` → 按中断收尾并
    允许下一轮重启进程。
- `stop()` 发 `cancel` 帧并结束进程（agent 的读取是阻塞的，`cancel` 帧要等到
  这一轮结束才会被处理，直接结束进程更彻底；状态都在磁盘上，下一轮重开）。

进程存活检查：每轮开始前 `isVmProcessRunning()`，被 `ensureAgentRunning`
因配置变更重启过时会自动重新拉起。进程自己退出（崩溃、被系统杀）时 native 发
`VmAgentExit`，这一轮按错误收尾而不是永远转圈；写入 stdin 失败同理。

## 5. 和聊天界面的关系

- 智能体模式不再嵌入 zeroclaw 的 WebView dashboard，直接走 mLm 自己的聊天界面。
- 工具调用轨迹放在 reasoning 面板；后续可以做成独立的工具卡片。
- 智能体模式的模型栏显示当前实际使用模型（`本地 · <模型>` 或 `<提供商> · <模型>`），
  点击打开 `AgentModelPickerModal`：
  - 本地模型：列出 `LLMs/llm` 下的模型，点选会加载（如需）并切到 `agentBackend='local'`；
  - 远程提供商：列出所有提供商，点进去看该提供商的全部模型（可搜索、可刷新），
    选择后切到 `agentBackend='remote'`；不再需要先改提供商默认模型。
  - 之前通过 `agentBackend` 选择的本地模型在重启后仍保留；没有提供商时默认本地。

## 5.1 提供商模型列表（远程模式）

- 提供商卡片显示模型数量，点卡片进入「模型列表」：全部模型 + 搜索 + 拉取模型列表，
  点任意模型即设为当前模型并关闭。
- 列表页/详情页的「拉取模型列表」会把结果写回 provider 并立即持久化；如果当前
  选中的模型不在新列表里，`saveProvider` 会自动把它对齐到 `defaultModel` 或第一个
  模型，所以聊天栏的显示会同步更新。
- 编辑表单里的模型列表不再只显示前 12 个（可滚动 + 搜索），拉取后也会立即保存
  正在编辑的已存在提供商（名称/密钥等其它草稿仍点保存才生效）。

## 5.2 终端页的四个标签

终端页（`TerminalScreen`）有 智能体 / Linux / 画板 / 浏览器 四个标签，终端 WebView
切到其它标签时保持挂载（pty 会话不断），画板/浏览器按需挂载：

- 画板：`src/services/display/canvasHtml.ts`（内联 HTML），1000×1600 逻辑坐标，手绘 + 智能体指令；
  指令历史在 `src/services/display/displayBus.ts`（最近 300 条，重放恢复）。
- 浏览器：内置 WebView 浏览器（地址栏/前进/后退/刷新，`normalizeBrowserUrl` 自动补
  scheme）；智能体 `browser.open` 通过 displayBus 自动切标签并加载。

## 5.3 设备能力

见 [device-capabilities.md](device-capabilities.md)。设置 → 设备能力可开关桥
（127.0.0.1:8890）并申请相机/定位/传感器/通知权限；VM 里用 `mlm-device`，智能体用
内置 `device` 工具。

## 6. 已知限制

- 停止按钮是"杀进程"语义，不是优雅取消（`cancel` 帧的阻塞读取问题见上）。
- 网页对话（`mlm-agent --web`）是 agent 自带的可选功能，App 集成不启用。
- 首轮启动有约 100–500 ms 的解包 + proot 启动延迟，之后常驻。
