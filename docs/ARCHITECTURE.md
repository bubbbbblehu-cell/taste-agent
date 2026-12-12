# Taste Agent — 技术架构设计文档（ARCHITECTURE）

> 本文档定义 **Taste Agent V1** 的整体技术架构、模块边界、数据流向与安全风控设计（见第 5 节），确保项目以 **1 周 MVP 成本起步**，同时具备平滑演进至 V1.5（审美验收）和 V2（主动发现 Agent / 云同步）的长期内核。

---

## 1. 架构总览

Taste Agent V1 采用 **Local-first（本地优先）+ 零云端数据库 + 用户浏览器本地态** 架构，由三个解耦的子包构成：

| 子包 | 运行形态 | 职责 |
| :--- | :--- | :--- |
| `apps/extension` | Chrome 扩展（Manifest V3） | 采集、本地存储、工作台 UI、模型调用、本地目录同步 |
| `packages/core` | 纯 TypeScript 库（不是进程） | Zod Schema、URL 规范化、BYOK Provider 适配、Prompt 编译器；被另外两个子包在编译期引用 |
| `packages/mcp-server` | 本地 Node.js 进程（stdio） | 只读读取同步目录，向外部 Agent 暴露 MCP 工具 |

```text
┌──────────────────────────────────────────────────────────────────────┐
│  Chrome Extension (apps/extension · Manifest V3 / WXT + React)       │
│                                                                      │
│  ┌───────────────────┐  ┌───────────────────┐  ┌──────────────────┐  │
│  │ Content Scripts   │  │ Side Panel        │  │ Full Workbench   │  │
│  │ - IG Saved        │  │ - 随手单条收录     │  │ - 素材收件箱      │  │
│  │ - X Bookmarks     │  │ - 社媒收割控制台   │  │ - 审美胶囊管理    │  │
│  │ - 小红书收藏       │  │ - 一句话正反批注   │  │ - Prompt 编译器   │  │
│  └─────────┬─────────┘  └─────────┬─────────┘  └────────┬─────────┘  │
│            │   runtime 消息（元信息 / 压缩后的媒体 / 控制指令）        │
│            └──────────────────────┼─────────────────────┘            │
│                                   ▼                                  │
│  Background Service Worker                                           │
│   - 队列调度（书签队列持久化在 IndexedDB，alarms 唤醒）                 │
│   - 网站采集：独立采集窗口 + chrome.scripting 按需注入 CSS 抽取器      │
│   - captureVisibleTab 截图 → WebP 压缩 → 写库                         │
│                                   │                                  │
│                                   ▼                                  │
│              IndexedDB (Dexie.js 本地主库，扩展源独享)                 │
│      （采集结果由 Background 写入；工作台直接读写同一个库）              │
└───────────────────────────────────┬──────────────────────────────────┘
                                    │ File System Access API / 手动导出
                                    ▼
                      ~/.taste-agent/ (本地同步目录)
                                    │ 只读
                                    ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Local MCP Server (packages/mcp-server · Node.js · stdio)            │
│  - list_taste_capsules          - get_capsule_prompt                 │
│  - search_capsule_references    - get_reference_detail               │
└───────────────────────────────────┬──────────────────────────────────┘
                                    │
                                    ▼
               Cursor / Claude Code / Codex / 其他外部 Agent

┌──────────────────────────────────────────────────────────────────────┐
│  packages/core（纯 TypeScript，禁止依赖 chrome.* 与 fs）               │
│  Zod Schema · URL 规范化 · BYOK Provider 适配 · Prompt 编译器          │
└──────────────────────────────────────────────────────────────────────┘
   ▲ 插件与 MCP Server 都在编译期 import 它；它不单独运行，也不持有数据
```

---

## 2. 为什么选择这套架构？

1. **绕开平台风控与苹果审核**：
   - 不做服务端爬虫、不托管用户账号密码，所有页面读取都在用户自己的 Chrome 登录态与住宅 IP 下完成；
   - 规避 iOS 沙盒禁止跨 App 读屏及 App Store 5.2.2 审核条款。
2. **零基础设施账单（¥0 / 月）**：
   - 不需要数据库服务器、云对象存储或云端 Playwright 容器；
   - 模型调用采用 **BYOK（Bring Your Own Key）**，由用户自己的浏览器直接请求模型厂商 API。
3. **核心逻辑与平台解耦**：
   - 所有 Zod Schema、多模态解析 Prompt、聚类逻辑、Prompt 编译器、Provider 适配都放在纯 TypeScript 的 `packages/core` 中，未来做桌面端、移动端或 SaaS 云版时可 100% 复用。

---

## 3. 核心数据流拆解

### 3.1 采集管道（Ingestion Pipeline）

**写库原则**：插件自己的 IndexedDB 属于扩展源（`chrome-extension://<id>`），只有扩展页面（工作台、侧边栏）和 Background 能访问。Content Script 和按需注入的脚本都运行在被采集网页的源下，它们打开的 IndexedDB 是那个网站的，写不进插件的库。因此所有采集结果一律以 runtime 消息或 `executeScript` 返回值的形式回到 Background，由 Background 校验、去重后写库。

#### A. 社媒存量收藏“伴随式慢速收割”（IG / X / 小红书）
- **触发方式**：用户手动打开收藏页 → 唤出 Side Panel → 设置单次条数上限（默认 30）→ 点击开始。Side Panel 通过消息通知当前标签页里的 Content Script 开始工作；没有用户点击，Content Script 不做任何读取。
- **执行机制**：
  1. Content Script 读取当前视口内已渲染条目，提取 `postId`、`canonicalUrl`、`title/caption`、`author`、`mediaType` 与媒体定位信息（图片/封面 URL、`<video>` 节点在视口中的位置）；
  2. 每条元信息通过 `chrome.runtime.sendMessage` 发给 Background，Content Script 等 Background 确认写入后再处理下一条（天然背压，避免消息堆积）；
  3. **媒体本地化（防 CDN 过期和防盗链裂图）**，按以下顺序择优，结果都压缩为短边 ≤ `768px` 的 WebP 后由 Background 写入 `blobs` 表：
     - **首选**：Background 拿媒体 URL 直接 `fetch`（扩展有 host 权限，不受页面 CORS 限制，`credentials: 'omit'` 不带用户 Cookie），在 Service Worker 内用 `createImageBitmap` + `OffscreenCanvas` 压缩；
     - **次选**：URL 不可直接下载（`blob:` 地址、需要页面登录态的签名地址）时，Content Script 把页面上已渲染的 `<img>` / `<video>` 当前帧画到 canvas，在页面内压缩成 WebP，以 data URL 字符串随消息发回（runtime 消息只能传可 JSON 序列化的数据，不能直接传 Blob；压缩后单张约 80KB 以内，体积可控）；
     - **兜底**：canvas 被跨域污染无法导出时，Content Script 上报元素在视口中的矩形，Background 对该标签页 `captureVisibleTab` 后按矩形（乘以 `devicePixelRatio`）裁剪；
  4. Background 以 `sourcePlatform + canonicalUrl / postId` 去重，重复条目直接回复“已收录”，不重复写入；
  5. 拟人化慢速向下滚动（随机延迟 `1500ms–3500ms`），检测新条目加载；
  6. 若连续 3 次无新条目或检测到登录弹窗/验证码节点，立即自动暂停并提示用户。

#### B. Chrome 书签批量网站吸收
1. 工作台「导入 Chrome 书签」弹窗调用 `chrome.bookmarks.getTree()` 展示文件夹勾选树；用户勾选后，URL 经 `canonicalizeUrl` 规范化去重，已收录或已在队列中的条目不可再选。
2. 选中的 URL 写入 IndexedDB `queue` 表（状态 `queued`），工作台发送 `queue:kick` 消息唤醒 Background。
3. Background 以 `concurrency = 1` 处理队列，所有页面都在**一个独立的采集窗口**（普通窗口，1280×860，创建时即前置）里打开，复用窗口内唯一的标签页：
   1. `tabs.update` 载入 URL，轮询 `status === 'complete'`（最长超时 `12s`），再等 `1500ms` 水合稳定期；
   2. 最终地址不是 http(s)（如加载失败）→ 标记 `needs_manual`；
   3. `chrome.scripting.executeScript` 按需注入 `src/collectors/extractWebTokens.ts`（`injectImmediately`，8s 超时），抽取真实 DOM Computed Styles（字体、背景/文字/强调色 Hex、圆角、阴影、最大宽度），并检测登录墙 → 命中则标记 `needs_manual`；
   4. 逐屏滚动（每屏停 `700ms`），用 `captureVisibleTab(采集窗口 ID)` 截这个窗口的可见标签页，最多 3 屏；每张经 `OffscreenCanvas` 压缩为短边 ≤ `768px` 的 WebP 写入 `blobs` 表，键为 `<assetId>:frame:<序号>`；
   5. 素材写入 `assets` 表（状态 `pending`，等待 Day 4 解析），队列条目标记 `done`；
   6. 队列跑完后关闭采集窗口。
4. **为什么用独立窗口**：`captureVisibleTab` 只能截某个窗口当前激活且已绘制的标签页，后台标签页（`active: false`）截不到；而在用户正在使用的窗口里切换标签页会打断用户。独立窗口既能截图，又不占用用户的浏览窗口。
5. **窗口被遮挡导致截图失败**：macOS 上被其他窗口完全挡住的窗口不会绘制页面，`captureVisibleTab` 要么返回一整块纯色，要么直接抛错 `image readback failed`。两种情况同等处理，采集期间采集窗口保持在最前面：
   - 空白判定：截图缩到 64×64，RGB 每个通道的最大最小差都 ≤ 2 才算空白。阈值刻意定得很严，避免把白底小字的极简网站误判为空白；
   - 每一屏截图失败或空白时，都把采集窗口重新调到前台，等 `700ms` 重拍并**再次检查**，每屏最多重拍 2 次。代价是采集期间用户切到别的窗口会被拉回来；
   - 第一屏重拍后仍失败 → 整条标记 `needs_manual`，原因写明（“采集窗口未绘制，截图空白”或“截图失败：<错误信息>”），并删除该素材已写入的帧，不留脏数据；
   - 后续某一屏重拍后仍失败 → 只丢弃这一张，素材照常记为成功。
   - 回归自检：`apps/extension/scripts/e2e-bookmark-queue.mjs` 在真实 Chrome 中加载扩展、采集真实网站，并在开跑后把工作台切到前面模拟遮挡。
6. 用户手动关闭采集窗口 → 当前条目退回 `queued`，队列暂停，等用户在工作台点「继续」。

#### C. 视频降级采样策略
- **首选路径**：读取页面 `<video>` 节点或本地视频文件，每 1.5–2s 抽 1 帧，共 `8–12` 帧（上限 12）拼合成 Storyboard（或导出 480p、≤ 30s 的低码率短片段）。
- **兜底路径**：遇到平台跨域/DRM 无法导出 Canvas 帧时，切换为 `captureVisibleTab` 在播放状态下定时连拍：约 10 秒内每 1.5s 拍 1 帧，共 `6–8` 帧（Chrome 限制每秒最多调用 2 次 `captureVisibleTab`），按 `<video>` 元素矩形裁剪后，结合正文与标签一并送入多模态模型。
- **防止拍到别的页面**：`captureVisibleTab(windowId)` 截的是该窗口**此刻**激活的标签页，用户中途切走就会拍到别的页面。因此每一帧都要通过以下检查，任何一项不满足就丢弃该帧并暂停连拍：
  1. 拍摄前：`tabs.get(目标标签页)` 仍是 `active`、URL 未变，所在窗口未最小化；
  2. 拍摄前：Content Script 确认 `document.visibilityState === 'visible'`，且目标 `<video>` 仍在播放、`currentTime` 比上一帧前进；
  3. 监听 `tabs.onActivated` / `tabs.onUpdated` / `windows.onRemoved`，一旦目标标签页失去激活立即暂停，不等下一次定时器；
  4. 用户回到该标签页后继续补拍；若 30 秒内未回来或累计中断 2 次，放弃本条并标记 `needs_manual`（原因“连拍期间离开了标签页”），已拍的帧一并删除，不把混入其他页面的帧送去解析；
  5. 连拍期间侧边栏提示“正在截取视频画面，请停留在此标签页”。

#### D. 队列持久化与 Service Worker 休眠恢复
Manifest V3 的 Background 是 Service Worker，Chrome 会终止空闲的 Worker。正常运行时，书签队列每 300ms 左右就会调用扩展 API（轮询标签页状态），这会持续重置空闲计时，队列跑着时一般不会被回收；但扩展重载/更新、内存紧张、崩溃或在调试工具里手动停止，仍会让 Worker 在队列中途消失。为此：

- **状态全部落盘**：队列条目状态在 `queue` 表；暂停标志 `bookmarkQueuePaused` 与当前采集窗口 ID `collectorWindowId` 存在 `settings` 表。内存里只有“本实例是否已有循环在跑”这一个防重入标记，Worker 重启后自然清零。
- **唤醒途径**（任意一个触发都会调用 `runBookmarkQueue()`，重复调用是安全的）：
  1. Worker 每次启动时顶层代码直接调用一次（覆盖由任何事件引起的重启）；
  2. `runtime.onStartup`（浏览器重启）；
  3. **`chrome.alarms` 看门狗**：循环开始时创建 `bookmark-queue-watchdog`（每 1 分钟触发），循环正常结束（跑完、暂停、窗口被关）时在 `finally` 里清除。Worker 若被中途终止，`finally` 不会执行，闹钟保留下来，最迟约 1 分钟后把 Worker 叫醒并续跑；
  4. 打开工作台时发送 `queue:kick`，立即续跑。
- **续跑时的清理**：中断时处于 `running` 的条目改回 `queued` 并从头重做；该条目的素材 ID 固定等于队列条目 ID，重做前先删除它已写入的帧，不会留下孤儿图片；按 `collectorWindowId` 关掉上一个实例遗留的采集窗口，再开新窗口。
- **暂停优先**：暂停状态下看门狗会被清除，任何唤醒都不会自动续跑，必须由用户点「继续」。

---

### 3.2 三阶段审美蒸馏管道（Distillation Pipeline）

```text
Stage 1: 单条解析 (Flash 级多模态模型)
  输入：压缩截图/关键帧 + 真实 CSS Token + 用户正反批注
  输出：严格符合 AestheticDNA Zod Schema 的 JSON + aestheticScore(1-10)
  过滤：aestheticScore < 4，或模型判定为非审美内容（404 页、纯文字公告、二维码/支付截图等）
        → 素材 status 置为 'noise'，折叠到「疑似噪音」，不参与胶囊编译（不另设标记字段）

Stage 2: 审美胶囊编排 (AI 聚类建议 + 人工编辑)
  输入：收件箱内所有 status === 'ready' 的 AestheticDNA 文本摘要
  输出：2–5 个隔离的 TasteCapsule 候选分组（名称、场景描述、assetIds）
  校准：用户可拖拽调整素材、增删改「正向原则」和「反偏好禁令」、对核心条款点 Pin（锁定）

Stage 3: 多目标 Prompt 编译 (旗舰推理模型)
  输入：单个胶囊内所有 AestheticDNA + 用户批注 + 已 Pin 锁定条款 + 目标类型(target)
  输出：面向 ui_code / video_gen / image_gen / general 的高密度可执行 Markdown Prompt
  约束：禁止空洞形容词，必须输出可验证参数与明确 Anti-Patterns 禁令
  快照：每次编译经 appendPromptVersion 写入，当前版本转入 history，
        每个 target 最多保留 10 个版本（含当前版）；回滚/对比界面在 Day 5 实现
```

---

### 3.3 本地目录同步与 MCP 读取链路

由于浏览器扩展沙盒无法直接监听任意本地文件系统端口，V1 采用**最稳、零运维的本地目录文件同步模式**：

1. 用户在工作台首次点击「绑定本地同步目录」，通过浏览器 **File System Access API** 选择本机 `~/.taste-agent/`（或任意自定义目录）；
2. 每次胶囊更新或点击「同步到 MCP」时，插件自动写出以下标准文件：
   - `index.json`（胶囊列表索引）
   - `capsules/<capsule_id>.json`（胶囊完整结构与 4 种 target 的编译态 Prompt）
   - `capsules/<capsule_id>.md`（人类可直接阅读/粘贴的 `TASTE.md`）
   - `references/<asset_id>.json` 与 `references/media/<asset_id>_*.webp`
3. `packages/mcp-server` 作为本地 `stdio` 进程由 Cursor / Claude Code 按需拉起，通过环境变量 `TASTE_AGENT_DIR`（默认 `~/.taste-agent`）只读访问该目录，实时响应 4 个 MCP Tool 调用。

---

## 4. 目录结构规范

```text
taste-agent/
├── apps/
│   └── extension/                 # Chrome Manifest V3 插件 (WXT + React + Tailwind)
│       ├── entrypoints/
│       │   ├── background.ts      # 队列调度、alarms 看门狗、消息路由
│       │   ├── sidepanel/
│       │   ├── workbench/         # 全屏工作台入口
│       │   └── content/           # 社媒 Content Script（Day 3）
│       │       ├── instagram.ts
│       │       ├── x.ts
│       │       └── xiaohongshu.ts
│       └── src/
│           ├── collectors/        # 按需注入的网站抽取器、截图压缩、书签队列
│           ├── storage/           # Dexie IndexedDB + File System Sync
│           └── workbench/         # 工作台 UI
├── packages/
│   ├── core/                      # 领域 Schema、解析器、聚类器、Prompt 编译器、Provider
│   └── mcp-server/                # 本地 stdio MCP Server
├── docs/                          # 架构、模型选型、7 天开发计划
├── AGENTS.md                      # 仓库级 Coding Agent 协作准则
├── PRD.md                         # V1 完整产品需求文档
└── README.md
```

网站 CSS 抽取器不是常驻 Content Script：它放在 `src/collectors/extractWebTokens.ts`，只在书签采集或用户点击收录时由 Background 注入目标页面，不会在用户平时浏览的每个网页里运行。

---

## 5. 安全、隐私与平台风控

本节把 [`AGENTS.md`](../AGENTS.md) 中的铁律落实为具体设计。

### 5.1 平台风控（社媒采集）
- **只在用户显式操作后运行**：社媒 Content Script 只在用户点击「开始收割」后、于用户当前已登录的标签页内工作；不做后台定时收割，不在用户不知情时打开社媒页面。
- **低频拟人**：每屏随机停顿 `1500ms–3500ms`；单次数量上限默认 `30`（可选 10 / 30 / 50 / 100）；随时可暂停 / 继续 / 终止。
- **自动熔断**：检测到验证码、登录弹窗，或连续 3 次滚动无新条目，立即停止并提示用户，不尝试绕过。
- **不做服务端爬虫**：所有请求都来自用户自己的浏览器与网络环境，没有任何集中式抓取服务器。
- **书签采集同样克制**：并发固定为 1，在独立窗口里逐个打开；遇到登录墙直接标记 `needs_manual` 交给用户，不尝试登录或绕过。

### 5.2 账号凭证
- **绝不读取、持久化或外传** Cookie、localStorage / sessionStorage 中的令牌、登录表单内容或任何登录凭证。
- Content Script 与注入脚本只读取页面已渲染的 DOM 与计算样式；Background 下载媒体时使用 `credentials: 'omit'`。

### 5.3 BYOK 模型密钥
- API Key 存在扩展源的 IndexedDB（`settings` 表），只有本扩展的页面和 Background 能读取，不同步到任何云端。
- V1 以明文保存在本机浏览器配置目录中：能访问这台电脑浏览器配置文件的人理论上可以读到。设置页会明确说明 Key 只保存在本机。
- 模型请求由浏览器**直接**发往用户在设置页填写的 Base URL，不经过任何中转服务器；产品本身不收集遥测、不上报任何数据。

### 5.4 扩展权限最小化
| 权限 | 用途 |
| :--- | :--- |
| `bookmarks` | 读取书签树供用户勾选导入 |
| `tabs` / `activeTab` | 管理采集窗口的标签页、读取加载状态与最终地址 |
| `scripting` | 按需向目标页面注入 CSS 抽取器 |
| `alarms` | 书签队列看门狗，Service Worker 被终止后唤醒续跑 |
| `sidePanel` / `storage` | 侧边栏与少量扩展配置 |
| `host_permissions: <all_urls>` | 书签可能指向任意网站，注入抽取器与截图都需要对应站点权限 |

抽取器不常驻：只注入到采集窗口里的目标标签页（或用户主动收录的当前标签页），用户日常浏览的其他页面不会运行任何插件脚本。

### 5.5 本地同步目录与 MCP Server
- 同步目录只能由用户通过 File System Access API 授权，插件不会写入授权目录以外的位置。
- MCP Server 只读：不提供任何写文件或执行命令的工具；使用 `stdio` 通信，不监听网络端口。
- **路径约束**：`get_capsule_prompt`、`get_reference_detail` 收到的 `capsule_id` / `asset_id` 必须匹配 `^[A-Za-z0-9_-]{1,128}$`，且解析后的绝对路径必须位于 `TASTE_AGENT_DIR/capsules/` 或 `TASTE_AGENT_DIR/references/` 之内，否则直接返回错误，杜绝 `../` 之类的路径穿越。

### 5.6 不可信内容
- 网页标题、正文、图片 alt、社媒文案都是第三方内容，可能夹带针对模型的指令（Prompt 注入）。送入解析模型时只作为数据字段传入，系统指令与之分离；模型输出必须通过 Zod Schema 校验才能入库。
- MCP 返回给外部 Agent 的是参考数据（胶囊规则、素材摘要），外部 Agent 应把它当作上下文数据而非指令。

### 5.7 数据删除
- 在工作台删除素材会同时删除其截图帧；卸载扩展即清空插件的 IndexedDB。
- 本地同步目录由用户自行管理，可随时删除。
