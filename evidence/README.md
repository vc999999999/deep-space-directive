# 试跑证据索引

这里的 JSONL 是执行时生成的记录，不是预编写的演示结果。不同提示与场景版本不可混算；当前源码对应 `crew-next-action-v3`。在线试跑使用 `gpt-6-luna` 和 `reasoning_effort=none`。一次成对试跑不代表决定性的成功率。

- `v3-memory_kept.jsonl` 与 `v3-memory_missed.jsonl`：同一物理状态与候选，首轮输入只有 `memories` 不同。兑现组先直达动力舱；失约组先去气闸，`retreat_checked_tick` 真正写入；两组维修进度都到 100。
- `v1-state-stored.jsonl`：在线模型完成取装备、穿戴、移动和维修。`v2-autonomy.jsonl`（另有 v1 记录）：零玩家指令，模型提出治疗，洛克生命值 35 → 80，林岚急救包 1 → 0。
- v1 首轮两份记忆日志：两组都直达，未观察到路线差异。
- v2 路线日志：备选路线检查事件落地，但模型在中枢与气闸往返。`v2-state_equipped.jsonl` 记录供应商异常后由 `fallback` 等待，不能记为在线成功。
- `offline-fixture.jsonl`：当前代码的离线引擎验收场景，所有动作来源标记为 `fixture`。

定位证据时先找 `decision_requested`（模型的实际输入），再通过 `request_id` 找 `decision_proposed` 与 `action_started`，最后用 `action_id` 找 `action_completed` 并核对 `before / after`。`reason_summary` 只是选项说明，不能替代状态记录。各文件末行的 `run_finished` 汇总路径与结果。
