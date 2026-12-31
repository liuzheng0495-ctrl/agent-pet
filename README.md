# AgentPet — AI 桌宠助手

一个独立运行的 Windows 桌面宠物应用，支持自定义形象并完整兼容 Codex `.petpack` / `.zip` 宠物包生态（内置默认 V2 16 向眼神跟随小熊猫形象），可实时监听 **Codex 桌面端** 与 **Antigravity 桌面端** 的任务状态，一键跳转到指定对话。

## 核心特性

1. **自定义皮肤 & 完整兼容 Codex 宠物包**
   - 内置高清无损 Codex V2 默认形象（`1536×2288`，涵盖 9 种语义动作状态 + 16 方向鼠标视线跟随）。
   - 自动扫描本机 `%USERPROFILE%\.codex\pets\` 中已有的 Codex 宠物，支持一键导入 `.petpack`、`.zip`、宠物文件夹及自定义 WebP/PNG/GIF 形象。
   - **像素级鼠标穿透 + 光标防卡死守护**：点在桌宠或任务气泡上可拖拽与点击，周围透明空白区域 100% 鼠标穿透，不遮挡写代码。

2. **双端实时任务监听（发给别人的 Windows 也能零依赖运行）**
   - **原生 Hook 毫秒级推送**：内置 Go 静态编译的零依赖 `pet-hook.exe`，无需对方电脑安装 Node.js 或 Python，启动自动无损接入 `%USERPROFILE%\.gemini\config\hooks.json`（Antigravity）和 `%USERPROFILE%\.codex\hooks.json`（Codex）。
   - **本地会话日志兜底**：自动低开销扫描 Antigravity `brain` 与 Codex `.codex/sessions` 的最新日志，中途启动桌宠也能同步活跃任务。
   - **清晰区分三种状态**：
     - 🟢 **正在进行**：进入专注工作动画，显示实时工具步骤。
     - 🟠 **需要你交互**：遇到权限确认、提问弹窗或方案待审阅时，切换为招手等待/审阅动画，头顶弹出常驻高亮气泡并播放清脆双音提醒。
     - 🔵 **处理结束 / 出错**：完成时欢呼跳跃并播放柔和完成提示音。

3. **点击跳转到指定对话**
   - 内置零依赖原生 `pet-win32.exe` 窗口助手，点击气泡或任务列表即可将对应的 **Antigravity 桌面端** 或 **Codex 桌面端** 窗口强制切到最前台，并默认自动触发 `Ctrl + K` 填入该对话标题/提示词以快速定位。

## 下载与使用（Windows 10 / 11 x64）

前往本仓库 **[Releases](../../releases)** 页面下载：
- **安装版（推荐）**：下载并运行 `AgentPet-Setup-1.0.0.exe`，无需管理员权限，按向导安装后桌面与开始菜单会生成 **“AgentPet 桌宠助手”** 快捷方式。
- **便携免安装版**：下载 `AgentPet-Portable-1.0.0-win-x64.zip`，解压到任意目录双击 `AgentPet.exe` 即可运行。

### 日常操作
- **左键拖拽桌宠**：自由移动桌面位置
- **单击桌宠**：挥手互动 / 展开迷你任务抽屉
- **双击或右键桌宠（或点击系统托盘图标）**：打开完整 **任务与控制中心**
- **右上角 `▶ 模拟提醒`**：首次安装可一键体验 进行中 → 待交互 → 已完成 的完整动画与提示音效果。

## 本地开发与打包命令

```bash
npm install
npm run build:win-helpers
npm run typecheck
npm test
npm run dist:win
```
