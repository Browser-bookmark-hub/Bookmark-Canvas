# 外部时空上下文导出评审与待决策项

> 这是历史评审。最新实现、实测结果和兼容性见[导出验收记录](外部时空上下文导出验收.md)。

记录于 2026-12-20。评审覆盖 Bookmark-Canvas `afc180a`（`fix(导出): 外部时空上下文相关导出规范`），并对照 Bookmark-Research `f90ca85`（`feat(索引): 支持画布双账本和条目级导出上下文，补充 Codex 验收样本`）联合核对。当前工作区主分支为 `284e769`。

## 评审结论与边界核对

### 1. 原生数据零改动（已核实）

- 永久书签树、临时栏目存储、剪贴板复制粘贴、右键单栏目常规导出和画布同步包导出中的 `item` 字段**均未修改**。
- [`serializeTempItemForClipboard`](../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js#L6368) 仅新增默认关闭的可选参数 `preserveIds = false`，只在搜索导出 JSON 时显式传入 `true`。
- [`storageBCS_core.js`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L3429) 仅透传保留栏目级 `sectionMeta` 扩展字段，并在 `__readPermanentMainContentFromBcs` 增加只读校验选项 `requireStoredIdentityMap`，未改动任何书签节点结构。

### 2. 已完成的能力与双端闭环

| 导出 / 文档入口 | `afc180a` 改动 | 与 Bookmark-Research (`f90ca85`) 协同状态 |
| --- | --- | --- |
| 访问统计账本 & 时间追踪账本 JSON | 拆分为两个独立导出（`schemaVersion: 2`）；访问账本转置为按 `canonicalUrl` 聚合的 `records[]`；按书签数写 `id`（1 条）或 `bookmarks: [{ id }]`（多条）；顶层写入 `sectionMeta`（`capturedAt`、`ranges.recentDays`、`exportInfo`、`scope`） | `_normalize_ledger_export` 为每个关联 ID 建索引行并指向同一份 `ledgerRecord`；SQLite 新增 `items_identity(source_id, item_id)` 索引，按 ID `read` 直接命中并带回 `sectionMeta` |
| 搜索结果 JSON | 永久书签统一翻译为 BCS 持久化 `syncId`（严格校验同代 `identityMap`）；临时书签保留原 `id`；父子同时命中时去重并保留树位置与命中详情；统计上下文收口至 `sectionMeta` | 同 section 内 ID 唯一，可直接与原同步包 ID 对齐 |
| 信息大图 JSON / CSV | CSV 删掉冗余「统计时间范围」列，改为指标列头括号；JSON 导出临时栏目时保留原栏目 `id` / `sectionMeta`；统计范围与口径收口至 `sectionMeta`；更新 `?` 导出说明弹窗 | 单条按 ID 读取自动返回所属栏目的 `sectionMeta` |
| 综合排行 & 正在追踪 CSV / JSON | CSV 列头统一加括号周期（排行带时间范围，正在追踪带 `本轮追踪`）；修复排行 JSON 按时间/唤醒排序时 `visitCountRange` 误为 `null` 的问题；`json-meta` 写入 `sectionMeta` | 可按文本/URL 检索并读取 `sectionMeta`；节点本身无真实书签 ID（见下文事项 2） |
| 信息趋势图 CSV | `visits`、`wakes`、`activeTimeMs` 三列头加上当前选中周期括号 | 仅 CSV，不进 Research JSON 索引 |
| AI 规范模板（中 / 英） | `AGENTS_template_zh.md` / `AGENTS_template_en.md` 新增 `2.6 外部时空上下文的复制与导入` | 与 Research 的 `package-semantics.md`（中 / 英）逐条对齐 |

### 3. ID 反查性能评估

所有 ID 映射均只在点击导出时按需运行一次，平时渲染/浏览零开销，无 O(N²) 路径：

- **双账本导出**（[`createExportBookmarkLookup`](../Bookmark-Canvas-main/history_html/canvas_info_manage.js#L298)）：复用内存缓存 `cachedCatalog.byCanonical`，读 1 次 BCS 建 `chromeToSyncId: Map`（O(P)），每条账本记录 `Map.get`（O(1)），整体 O(P + R)。
- **搜索结果 JSON**（[`buildSearchExportJsonProtocol`](../Bookmark-Canvas-main/history_html/search/search.js#L6956)）：仅当结果包含永久书签时读 1 次 BCS（合并了原本永久树读取，几乎零额外开销），建 `syncIds: Map` 后 O(1) 翻译 + `Set` 去重，循环含 `yieldToMainThread()`。
- **信息大图导出**（[`canvas_info_metrics.js`](../Bookmark-Canvas-main/history_html/canvas_info_metrics.js#L880)）：临时栏目零反查；永久栏目读 1 次 BCS 建 `chromeIds: Map`（O(P)）查统计索引。

---

## 待决策项

### 事项 1：JSON 键顺序——将 `sectionMeta`（及搜索顶层 `searchMeta`）放回 `items` 之前

- **现状与证据**：
  - 双账本 JSON（[`canvas_info_manage.js:417`](../Bookmark-Canvas-main/history_html/canvas_info_manage.js#L417)）把 `sectionMeta` 放在文件开头（`stores` 之前）。
  - 但公共封装 [`addToProtocol`](../Bookmark-Canvas-main/history_html/canvas_export_info.js#L25) 在本次重构后，先遍历拷贝了原 `protocol` 的所有键（含整个 `items` 数组），最后才赋值 `result.sectionMeta = sectionMeta`（[第 39 行](../Bookmark-Canvas-main/history_html/canvas_export_info.js#L39)），导致信息大图、搜索、综合排行、正在追踪导出的 `sectionMeta` 全部掉到了整个 JSON 文件最末尾。
  - [`search.js:7158`](../Bookmark-Canvas-main/history_html/search/search.js#L7158) 在 `addToProtocol` 之后追加顶层 `protocol.searchMeta`，同样落在 `items` 最底部。
  - [`storageBCS_core.js:3439`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L3439) 透传 `payload.sectionMeta` 时也写在 `items` 之后。
- **影响**：对 Bookmark-Research（`json.loads` 解析）无影响；但对人工审阅或无插件 AI 按 `AGENTS_template` 只读大 JSON 文件头部（head）时，会看不到 `sectionMeta` / `searchMeta`。
- **可选方案**：
  - **推荐**：修改 `addToProtocol`、`search.js` 和 `storageBCS_core.js`，统一把 `sectionMeta`（及 `searchMeta`）插在 `items` 之前（紧跟 `descriptionMd` 之后），与双账本 JSON 保持一致。无测试依赖末尾顺序，改动极小、零破坏性。
  - **暂缓**：保持现状。

---

### 事项 2：综合排行 & 正在追踪 JSON 是否补齐真实书签 ID

- **现状与证据**：
  - [`buildBookmarkPayloadItems`](../Bookmark-Canvas-main/history_html/canvas_info_manage.js#L1323) 导出的 `bookmark` / `folder` / `domain` 节点只包含 `type`、`title`、`url`、`searchMeta`（及 `children`），**没有写入真实书签 ID**（对应 Bookmark-Research 验收样本 `tests/fixtures/canvas-exports/composite-7.json`）。
  - Bookmark-Research 对无 `id` 的普通 section 节点会基于位置和内容生成合成 ID（`tempId_<sha256前16位>`），因此单文件内可按文本/URL 检索并带回 `sectionMeta`，但**无法用原同步包的 `syncId_*` / `tempId_*` 跨文件精确反查**。
- **需要权衡的边界**：
  1. **一网址多书签（`r.kind === 'bookmark'`）**：排行和正在追踪按 `canonicalUrl` 聚合。1 个书签可直接写 `id`；多个书签按既定原则应写 `bookmarks: [{ id }]`（不挑代表 ID、不写数组进 `id`）。但 Bookmark-Research 目前仅在双账本 `_normalize_ledger_export` 中支持展开 `bookmarks[].id`，普通 `bookmark-canvas-section` 尚未展开（仍落回合成 `tempId_<hash>`，但 `raw_json.bookmarks` 可见全部 ID）。
  2. **文件夹 / 域名维度（`r.kind === 'folder' | 'domain'`）**：文件夹节点本身有原生 ID，但子项 `r.leaves` 是打平后的后代列表；若父子文件夹同时上榜，给 `leaves` 写原 ID 会触发 Bookmark-Research 同 section 内 `Duplicate item id` 报错。域名组无原生文件夹 ID。
  3. **性能**：若补充，复用同文件内已缓存的 `cachedCatalog` + `createExportBookmarkLookup()`，耗时仅数毫秒，无性能压力。
- **可选方案**：
  - **方案 A（保持现状）**：定位区分清楚——排行/正在追踪作为榜单快照使用，跨文件按真实 ID 精确反查统计统一走双账本导出。
  - **方案 B（仅补书签维度 + 文件夹自身 ID）**：`r.kind === 'bookmark'` 复用 `exportIdentity`（单书签写 `id`，多书签写 `bookmarks: [{ id }]`，未收藏不写）；`r.kind === 'folder'` 仅给文件夹本身写 ID，不给打平重复的 `leaves` 写 ID；后续按需再在 Bookmark-Research 补充普通 section 的 `bookmarks[]` 索引展开。

---

### 事项 3：信息管理兜底扫描 `bcs:canvas` 时补齐英文临时栏目路径

- **现状与证据**：
  - [`canvas_info_manage.js:756`](../Bookmark-Canvas-main/history_html/canvas_info_manage.js#L756) 在内存 `CanvasModule.CanvasState.tempSections` 未就绪的兜底分支中，使用 `/临时栏目.*\.json$/i.test(n.file || '')` 筛选临时栏目。
  - 对照 [`storageBCS_core.js:5535`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L5535) 的标准判定 `/(^|\/)(Temporary|Temporary Sections|临时栏目)\//i`，该兜底正则漏掉了英文环境路径 `Temporary/...json`。
- **影响**：画布主页面正常运行时走内存 `tempSections` 不会触发；仅在独立上下文或 `tempSections` 未加载时触发兜底分支，英文环境下会导致账本导出缺失临时书签 ID。
- **可选方案**：
  - **推荐**：对齐 `storageBCS_core.js`，改为 `/(^|\/)(Temporary|Temporary Sections|临时栏目)\/.*\.json$/i.test(n.file || '')`（1 行改动）。
  - **暂缓**：保持现状。

---

### 事项 4：两处轻量细节打磨

1. **信息大图导出永久栏目补上 `skipIdentityMapHeal: true`**
   - **位置**：[`canvas_info_metrics.js:898`](../Bookmark-Canvas-main/history_html/canvas_info_metrics.js#L898)。
   - **说明**：当前调用的是裸 `readPermanentMainContentFromBcs()`，仅用于构造 `syncId -> chromeId` 查统计索引；补上 `{ skipIdentityMapHeal: true }` 可与搜索、账本一致，保证只读导出流程绝不隐式触发修复或写入副作用。
2. **趋势图中文 CSV 表头中英混排**
   - **位置**：[`charts/bookmark_trends.js:516`](../Bookmark-Canvas-main/history_html/charts/bookmark_trends.js#L516)。
   - **说明**：中文环境下当前表头为 `date, visits（近30天）, wakes（近30天）, activeTimeMs（近30天）`（英文字段名 + 中文括号与中文周期），与信息大图/排行的全中文列名不一致。
   - **可选方案**：
     - **A**：中文环境改为全中文列名（`日期`、`访问次数（近30天）`、`唤醒次数（近30天）`、`综合毫秒（近30天）`），与其余 CSV 导出统一；
     - **B**：保持现状（保留固定英文指标键名，便于脚本解析）。

---

## 决策与实施结果

| 编号 | 事项 | 改动成本 | 涉及仓库 | 状态 |
| --- | --- | --- | --- | --- |
| 1 | `sectionMeta` / `searchMeta` 移回 `items` 之前 | 低 | Bookmark-Canvas | `[x]` 已完成（`canvas_export_info.js`、`search.js`、`storageBCS_core.js`） |
| 2 | 综合排行 / 正在追踪 JSON 补真实书签与文件夹 ID | 中 | Bookmark-Canvas | `[x]` 已按方案 B 完成（书签维度写 `id` / `bookmarks[].id`，文件夹维度写文件夹自身 ID，域名子项写书签 ID，内置同 section ID 去重保护，同步更新 `AGENTS_template` 2.6；`canvas-temp` 不继承外部 ID） |
| 3 | `canvas_info_manage.js:756` 英文临时栏目路径兜底 | 极低 | Bookmark-Canvas | `[x]` 已完成（对齐 `storageBCS_core.js:5535` 匹配 `Temporary` / `Temporary Sections` / `临时栏目`） |
| 4a | `canvas_info_metrics.js:898` 补 `skipIdentityMapHeal: true` | 极低 | Bookmark-Canvas | `[x]` 已完成 |
| 4b | 趋势图中文 CSV 表头全中文化 | 极低 | Bookmark-Canvas | `[x]` 已完成（中文表头为 `日期`、`访问次数（...）`、`唤醒次数（...）`、`综合毫秒（...）`，英文保持 `date` / `visits` / `wakes` / `activeTimeMs`，同步更新 `tools/build-echarts/test.cjs`） |

验证结果：
- 7 组 Node 单元测试共 **204/204 通过**；
- Edge Beta 独立隔离配置真浏览器测试（`tools/build-echarts/test.cjs`）**25/25 通过**；
- Edge Beta CDP 端到端实测验证全部 4 项修改（真实扩展加载、真实 BCS `syncId`/`tempId` 生成、综合排行书签/文件夹/域名与正在追踪导出、信息大图永久栏目只读导出、中英文趋势 CSV 导出），并将 5 份真浏览器导出的 JSON 直接喂入 Bookmark-Research 索引器全部解析通过。
