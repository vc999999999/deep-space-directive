# 《深空指令》NPC Agent 参考实现

这是技术垂直切片，不是图形游戏。它用六个房间的简化状态模拟器验证**局部观察 → 事件记忆 → 选择动作 → 引擎校验和写入 → JSONL**。只需 Python 3.9+，只用标准库，不需安装依赖。

```bash
python3 demo.py --out out/fixture.jsonl
python3 -m unittest -v
```

默认 `fixture` 是用于验收引擎的确定性策略，**不是模型**。它跑七个场景：储物舱取供氧、已装备、接应兑现、接应失约、无新指令的治疗、直达门关闭后的绕行、双船员轮班。`test_reference.py` 检查两组记忆对照除记忆外快照相同，并覆盖知情权限、接应期限和去重、共享资源占用、途中关门、迟到及伪造的提案。

## 多角色调度

`scheduler.py` 提供帧式实时调度。世界状态、日志和动作结算只发生在调用 `Scheduler.run()` 的模拟线程；策略请求在线程池中执行，只拿到快照 JSON 副本。移动、拾取、穿戴和等待为 1 帧，维修与治疗为 2 帧。

角色选择等待后进入休眠，只有其决策视图（观察、候选动作、记忆 ID）变化才以 `observation_changed` 唤醒。请求在飞期间若决策视图改变，旧提案以 `STALE_CONTEXT` 拒绝并立即用 `context_changed` 重问；无关的世界版本变化不会使提案失效。非过期失败按 1、2、4、8 帧指数退避重试，退避中的角色仍算忙碌，`max_frames` 仍然兜底。若失败时世界未变且来源是 `model`，仍会先执行 fallback `Wait`。

fallback 等待结束后，调度器会以 `retry` 再次请求策略。动作在执行途中失效时，下一次请求使用 `action_failed`。达到帧数上限时，在途请求和动作会以 `FRAME_LIMIT` 收尾并释放角色。Godot 的定时调度器在全员休眠时暂停计时，开门等可见变化会唤醒相关角色。单角色 CLI 的重试计入原有的八次决策上限。

`crew_shift` 中洛克受伤，阿修修动力，林岚同时照护：

```bash
python3 demo.py --scenario crew_shift
```

## 在线模式

使用支持严格 JSON Schema 的 OpenAI Chat Completions 兼容服务。API Key 请在自己的终端安全配置，不要写进仓库；程序不会从 `.env` 自动加载。

- `OPENAI_API_KEY`：凭证，必需。
- `DSC_MODEL`：支持结构化输出的模型 ID，必需。
- `OPENAI_BASE_URL`：兼容服务地址，默认官方 API。
- `DSC_REASONING_EFFORT`：可选，仅当供应商支持时使用。
- `DSC_TIMEOUT_S`：Python 请求超时，默认 15 秒。
- `DSC_STT_MODEL`：语音转写模型 ID，仅语音文件输入和服务端转写需要。

```bash
python3 demo.py --mode model --scenario memory_kept --out out/memory-kept.jsonl
```

CLI 不交互录音。可用 `--transcript` 提供转写文本，或在在线模式下用 `--audio` 发送音频文件；两者互斥，一次只能用于指定的单角色场景。识别出的意图替换场景预置目标，并以 `source: "voice"` 写入 `player_goal_set`；无法识别或供应商失败时不执行动作。转写文本属于玩家数据，会写入 trace，公开日志前必须审查。

日志里的 `fixture` 表示离线测试策略；`model` 表示模型；`fallback` 表示线上异常后引擎暂停。`run_finished` 是结果摘要；JSONL 每一行都是事件，含触发、快照、动作依据引用、失败原因与状态差异。

## HTTP 适配服务

`server.py` 是无状态 HTTP 适配层，供 Godot 等客户端引擎在持有权威世界状态后提交快照：

```bash
python3 server.py --mode fixture --host 127.0.0.1 --port 8765
```

- `GET /healthz`：返回模式与提示版本。
- `POST /v1/propose`：请求体为 `decision_requested.snapshot` 同形 JSON，返回提案、来源、提示版本和耗时。
- `POST /v1/intent`：请求体 `{"text": "..."}`，返回玩家意图。
- `POST /v1/transcribe`：原始音频请求体，可用 `?filename=x.wav` 指定文件名；只在 `model` 模式可用，空音频返回 `EMPTY_AUDIO`。

JSON 限制 256 KB，音频限制 10 MB，连接 socket 超时 30 秒。设置 `DSC_SERVER_TOKEN` 后，所有请求都需要 `Authorization: Bearer <token>`，比较使用恒定时间函数。服务不验证动作是否可执行；客户端引擎仍是权威方，必须自行校验提案。Godot 客户端默认超时 20 秒，略长于上游默认 15 秒。

## Godot 4 权威引擎

`godot/` 是 Godot 4.3 工程，GDScript 实现世界、记忆、运行时、调度、离线策略和简单 2D UI；Python 只保留模型适配服务。先启动适配服务，再用 Godot 4.3 打开 `godot/project.godot`：

```bash
python3 server.py --mode model --host 127.0.0.1 --port 8765
# 离线验收时不启动服务，直接在 UI 中选择 offline fixture
```

主界面显示六个房间、船员生命值/供氧/急救包、装备位置、反应堆进度和门状态。点击门按钮会开合门并写入 `world_event`；场景下拉框可运行七个场景；调度器每推进一个 timed frame 都刷新 UI 和 trace。`Export trace` 写到 `user://traces/<run_id>.jsonl`（macOS 通常在 `~/Library/Application Support/Godot/app_userdata/Deep Space Directive/traces/`），可直接用 `replay.py` 回放。

麦克风不在启动时启用。首次按住 Push to talk 才创建并播放 `AudioStreamMicrophone`，因此 macOS 权限提示只在首次按键时出现；`Record` 总线始终静音，避免把麦克风声音播放出来。松开后保存 WAV 并 POST 到 `/v1/transcribe`。离线场景中也可注入/返回语音意图：若当前没有运行中的调度器，会为该目标新建调度器并以 `voice_goal_finished` 结束，不写第二个 `run_finished`。

金标与一致性测试：

```bash
python3 tools/export_golden.py
godot --headless --path godot --import
godot --headless --path godot --script res://tests/parity_test.gd
godot --headless --path godot --script res://tests/ui_test.gd
```

`test_golden.py` 会比较当前 Python 输出和 `godot/tests/golden.json`；若失败，运行 `python3 tools/export_golden.py` 更新。parity 测试逐场景深比较决策快照、动作选择、完成后的状态和摘要，并覆盖过期/替代提案、伪造记忆引用、装备占用、途中关门、导出 JSONL 和退避重试。已通过无头导入、parity、fixture 自动启动和 fixture 服务端自动启动；真实麦克风、在线模型服务和人工 GUI 交互尚未完整验证。

## 日志回放

`replay.py` 把 JSONL 按 `run_id` 分组，列出世界事件、记忆写入、玩家目标、语音事件、请求 → 提案/失败 → 动作 → 完成/失败链，并展开动作前后状态差异：

```bash
python3 replay.py out/fixture.jsonl
python3 replay.py out/fixture.jsonl --run RUN_ID --html out/replay.html
```

末尾会标记没有完成记录的动作、完成来源与开始来源不一致的动作、没有任何结果的请求。`--html` 生成单个静态文件，快照折叠在 `<details>` 中，内容已转义。

## 怎样改代码

- `memory.py`：事件记忆的权限、去重和检索。
- `engine.py`：房间和状态、承诺结算、候选动作、引擎权威执行。
- `runtime.py`：`prepare()` 保存请求上下文和决策视图，`accept()` 校验引用、版本和视图，`resolve()` 统一处理提案或供应商异常。
- `scheduler.py`：多角色实时帧调度、休眠唤醒、过期重问和指数退避。
- `providers.py`：Python 模型适配；`fixture()` 是测试策略，在线模式不会调用它。
- `voice.py`：语音转写和玩家意图分类。
- `server.py`：无状态 HTTP 适配层。
- `replay.py`：JSONL 文本/HTML 回放。
- `godot/scripts/`：Godot 权威世界、运行时、调度、场景、UI 和客户端适配。

正式项目可把 Godot 世界作为权威引擎，只保留 Python 模型适配侧。日志含局部输入、玩家语音转写和全局调试状态，公开前应审查；示例无真实玩家信息或凭证。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。
