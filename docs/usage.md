# DSH Orchestrator

在插件详情页为 Planner、Executor 和 Advisor 分别选择模型和推理强度。可选强度来自 DSH 当前模型目录，选择模型后恢复该模型的默认强度。聊天中从原生模型菜单选择 Orchestrator。

Planner 在前台任务开始时规划。Executor 通过原会话工具执行任务，可在选方案、遇到反复失败或交付前，通过 consult_advisor 获取独立建议。咨询次数由 Executor 决定。工具仅对 Orchestrator 步骤开放。Advisor 收到当前有效会话的文本、工具调用与结果、规划和咨询问题，附件以名称表示，隐藏推理与厂商回放数据不转发。咨询失败会向 Executor 返回工具错误，Executor 可以继续或再次咨询。

聊天记录和轨迹按实际调用展示模型、推理强度（显式配置时）、状态和可用的耗时及用量。聊天中的「角色轨迹」在工具步骤折叠时也可见。展开可查看每次调用，再点角色行可查看规划、咨询问题、建议和调用 ID。每次调用的原始记录写入活动 profile 的 orchestrator-traces 目录，按运行生成 JSONL 文件。标题及上下文压缩等后台请求仅使用 Executor。

本版适配 DSH Core 0.4.0-alpha.1、0.3.0-rc.2 和 0.3.0-alpha.1。运行 npm test 检查调度逻辑。
