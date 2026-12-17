# Yuanchen Wang — Portfolio / 王元辰 · 作品集

Live site: [wyc79.github.io](https://wyc79.github.io)

Personal portfolio of **Yuanchen Wang** (王元辰) — game developer and USC MSCS (Game Development) student. Static site on GitHub Pages: bilingual EN/ZH, light/dark theme, project pages, and an optional RAG chat agent.

王元辰的个人作品集网站：游戏开发者，南加州大学计算机科学硕士（游戏开发方向）。托管于 GitHub Pages，支持中英文切换、明暗主题、项目详情页，以及可选的 RAG 问答助手。

---

## English

### What’s here

| Area | Description |
|------|-------------|
| **Landing** (`index.html`) | P3-style menu into Projects, Skills, Education, Publications, Agents, Toolbox, with a small real-time stone that follows the selection and opens Ask AI (the same stone is the chat launcher on every page) |
| **Projects** | Game work (Only Fights as engineering lead, Cemented Dreams, Nothing Can Go Wrong, Hold the Gate, Code Breaker, Gyrotris) plus engine / rendering / CAD / AD tooling, and the flip card minigame; **Mini Games** (`pages/mini-games.html`) explains Skill Jam, the flip card game and the stone EXP bar |
| **Skills** | Skill lists, with **Skill Jam** playable below them: a parking-lot puzzle with the skills as cars, a live level editor and a solver |
| **Education / Publications** | Background, coursework, and research |
| **Agents** | Agent skills, with **Agent Bricks** below the list: a brick-breaker whose pixel wall spells out the skill names |
| **Toolbox** | In-page word cloud and QR code generators |
| **Chat** (`chat/`) | Role-aware RAG assistant over site content (see [`chat/README.md`](chat/README.md)) |

### Stack

- Static **HTML / CSS / vanilla JS** (no site framework)
- Client scripts: theme, i18n, page header, landing menu, shared stone renderer (`stone-renderer.js`), chat widget
- Optional chat backend: Tencent SCF + DeepSeek (API key never in the repo)
- Chat index pipeline: Python package under `chat/`

### Preview locally

Browsers block `fetch()` on `file://`, so serve over HTTP from the repo root:

```bash
python -m http.server 8000
```

Open `http://localhost:8000`.

### Chat index (after editing site content)

```bash
cd chat
pip install -e ".[dev]"
python build.py
```

Full pipeline, eval, and deploy notes: [`chat/README.md`](chat/README.md).

### License

[MIT](LICENSE) © 2026 wyc79

---

## 中文

### 内容概览

| 区域 | 说明 |
|------|------|
| **首页**（`index.html`） | P3 风格菜单，进入项目、技能、教育、论文、智能体、工具箱；旁边的小型实时渲染石头随选中项变化，点击即可打开“问 AI”（每个页面的聊天入口都是这块石头） |
| **项目** | 游戏作品（担任工程负责人的 Only Fights，以及 Cemented Dreams、Nothing Can Go Wrong、Hold the Gate、Code Breaker、Gyrotris）及引擎 / 渲染 / CAD / 自动微分等工程项目，以及翻牌小游戏；**小游戏**页（`pages/mini-games.html`）介绍 Skill Jam（技能停车场）、翻牌游戏和石头经验条 |
| **技能** | 技能列表，下方可以直接试玩 **Skill Jam**（技能停车场）：以技能为车的停车场益智游戏，带实时关卡编辑器与求解器 |
| **教育 / 论文** | 背景、课程与科研经历 |
| **智能体** | Agent 技能合集，列表下方是 **智能体打砖块**：砖墙由技能名字的像素拼成的打砖块游戏 |
| **工具箱** | 站内词云与二维码生成器 |
| **问答**（`chat/`） | 基于站内内容的角色感知 RAG 助手（详见 [`chat/README.md`](chat/README.md)） |

### 技术栈

- 静态 **HTML / CSS / 原生 JS**（站点无前端框架）
- 客户端脚本：主题、中英文、页头、首页菜单、共享石头渲染器（`stone-renderer.js`）、聊天组件
- 可选聊天后端：腾讯云 SCF + DeepSeek（密钥不进仓库）
- 索引构建：`chat/` 下的 Python 包

### 本地预览

浏览器会拦截 `file://` 下的 `fetch()`，请从仓库根目录起一个 HTTP 服务：

```bash
python -m http.server 8000
```

然后打开 `http://localhost:8000`。

### 更新聊天索引（改站内内容后）

```bash
cd chat
pip install -e ".[dev]"
python build.py
```

完整流水线、评测与部署说明见 [`chat/README.md`](chat/README.md)。

### 许可证

[MIT](LICENSE) © 2026 wyc79
