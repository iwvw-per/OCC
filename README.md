# OCC (OpenCodeUI)

为 [OpenCode](https://github.com/anomalyco/opencode) 打造的第三方 Web / 桌面客户端，基于 [OpenCodeUI](https://github.com/lehhair/OpenCodeUI) 深度定制。

## 核心功能

- **多会话与分屏对话**：流式渲染 Markdown（Marked + KaTeX + Shiki 代码高亮）、行内代码点击复制、工具调用与 Diff 预览、子代理会话联动。
- **工作区与终端**：文件树浏览、多文件变更对比、内置 WebGL 终端（xterm.js）。
- **多端与多服务**：支持 Web / PWA、移动端响应式布局与 Tauri 2 桌面端，支持多服务器连接与偏好同步。
- **效率增强**：`@` 文件提及、`/` 斜杠命令、命令面板、自定义快捷键、8 套内置主题与浏览器通知。

## 技术栈

React 19 · TypeScript · Vite 8 · Tailwind CSS v4 · Shiki · Marked / KaTeX · CodeMirror 6 · xterm.js · Tauri 2

## 本地开发

需先启动 OpenCode 后端（默认监听 `127.0.0.1:4096`）：

```bash
opencode serve
```

启动前端开发服务器（`http://localhost:5173`，`/api` 自动代理到 `127.0.0.1:4096`）：

```bash
npm install
npm run dev
```

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务器 |
| `npm run validate` | 顺序执行类型检查、ESLint、单元测试与生产构建 |
| `npm run typecheck` | TypeScript 类型检查（`tsc -b`） |
| `npm run lint` | ESLint 检查 |
| `npm run test:run` | 运行全部 Vitest 单元测试 |
| `npm run build` | 构建 Web 生产产物 |
| `npm run tauri build` | 构建 Tauri 桌面客户端 |

## Docker 部署

```bash
# 仅前端（连接已有 opencode serve）
docker compose -f docker-compose.standalone.yml up -d

# 完整栈（Gateway + Frontend + Backend）
cp .env.example .env
docker compose up -d
```

> 使用反向代理（Nginx / Caddy）转发时需禁用 SSE 缓冲（Nginx：`proxy_buffering off;`；Caddy：`flush_interval -1`）。

## 许可证

[GPL-3.0](./LICENSE)
