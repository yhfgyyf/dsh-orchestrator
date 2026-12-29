# DSH Orchestrator

DSH 的多模型调度插件。每轮任务先由 **Planner** 制定计划，再由 **Executor** 执行。遇到关键决策、反复报错或需要独立复核时，Executor 可以自动咨询 **Advisor**，再结合建议继续执行。

## 安装与使用

1. 从 [Releases](https://github.com/yhfgyyf/dsh-orchestrator/releases/tag/v0.2.8-alpha.1) 下载 `.tgz`。在 DSH Desktop 的「插件 → 添加插件」中输入 `.tgz` 文件的绝对路径，点击「直接安装 → 立即启用」。若已安装旧版，请先记下三个角色的模型和推理强度，再卸载旧版。命令行用户可在下载目录运行以下命令，将 `web` 换成自己的 profile 名称。

   ```sh
   dsh plugin --profile web add ./dsh-orchestrator-0.2.8-alpha.1.tgz
   ```

2. 打开「插件 → Orchestrator → 角色模型」，为三个角色分别选择模型和推理强度。
3. 在聊天的模型菜单选择 **Orchestrator**，照常发送任务。展开「角色轨迹」即可查看实际参与的角色、使用的模型，以及 Advisor 收到的问题和给出的建议。

0.2.8-alpha.1 支持 DSH Core `0.4.0-alpha.1`、`0.3.0-rc.2` 和 `0.3.0-alpha.1`。使用 `0.2.3-alpha.2` 内核的用户请使用 [0.2.4](https://github.com/yhfgyyf/dsh-orchestrator/releases/tag/v0.2.4)。[详细使用说明](https://github.com/yhfgyyf/dsh-orchestrator/blob/main/docs/usage.md)

## 角色模型配置

![Planner、Executor 和 Advisor 的模型与推理强度](images/model-settings.png)

## 运行轨迹

![Planner 规划、Executor 请求工具、Advisor 提供建议、Executor 继续执行](images/role-trace.png)
