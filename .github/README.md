# DSH Orchestrator

DSH 的多模型调度插件。每轮任务先由 **Planner** 制定计划，再由 **Executor** 执行。遇到关键决策、反复报错或需要独立复核时，Executor 可以自动咨询 **Advisor**，再结合建议继续执行。

## 安装与使用

1. 从 [Releases](https://github.com/yhfgyyf/dsh-orchestrator/releases/latest) 下载并解压插件安装包 `.tgz`。在 DSH 的「插件 → 添加插件」中输入解压后 `package` 目录的绝对路径，按提示完成安装。
2. 打开「插件 → Orchestrator → 角色模型」，为三个角色分别选择模型和推理强度。
3. 在聊天的模型菜单选择 **Orchestrator**，照常发送任务。展开「角色轨迹」即可查看实际参与的角色、使用的模型，以及 Advisor 收到的问题和给出的建议。

适配 DSH Core `0.2.3-alpha.2`。[详细使用说明](https://github.com/yhfgyyf/dsh-orchestrator/blob/main/docs/usage.md)
