# Bookmark Canvas: WebGPU（HTML-in-Canvas）画布渲染引擎移植与改造实施计划

> 定位：基于 Chrome / Edge 157+ 正式版 `HTML-in-Canvas` 标准与 `berkantay/gpucanvas`（v0.6.0，MIT 协议）底层图集管线，一次性替换 Bookmark Canvas 现有 DOM CSS 缩放渲染底座的完整工程实施方案。

---

## 一、背景、痛点诊断与实机测量基线

### 1. 现有纯 DOM 画布引擎的物理天花板

当前画布通过修改 `#canvasContent` 容器的 `transform: translate3d(x, y, 0) scale(s)` 驱动整棵 DOM 树平移与缩放，受限于浏览器 Blink / Viz 合成器机制，存在两个无法靠上层 JS 调优根除的瓶颈：

1. **连续缩放击穿光栅化缓存**：平移可复用图层瓦片，但连续滚轮/捏合改变 `scale(s)` 时，若子卡片不分层，浏览器需对大量圆角、阴影、书签文本与图标反复重跑光栅化；若对卡片加 `will-change: transform` / `contain: paint`，又会产生大量独立 `RenderSurface`，导致合成器 Draw Call 与内存开销急剧攀升。
2. **远景全视口同屏导致虚拟化失效**：视口虚拟化仅在局部放大时生效；当缩放到 `10%~30%` 鸟瞰全局时，所有卡片同时进入视口。为避免主线程卡死，现有代码被迫引入复杂的妥协链路（`low-detail` 低细节掏空树 DOM、`.temp-tree-skeleton` 骨架屏、`canvas-low-detail-ripple` 波纹分批切换、`viewportLowDetail` 3s 边缘降级、`virtualizationUnloadDelayS` 6s 离屏拆建），不仅代码体量膨胀数千行，仍在缩放临界区和快速平移时存在闪烁隐患（见 [限制与妥协.md](限制与妥协.md) 限制七）。

### 2. 目标技术路线：`HTML-in-Canvas` + WebGPU 图集管线

参考实现 `berkantay/gpucanvas`（v0.6.0，MIT 协议）并非 Rust/WASM 自绘 UI，而是 **100% 零运行时依赖的纯 TypeScript + WebGPU（WGSL 着色器）+ WICG `HTML-in-Canvas` 标准**（Chrome 157 与 Edge 157 已于 2026 年 11 月默认开启稳定版支持）：

- **真实 DOM 离线拍照后即刻静默**：卡片保持真实 HTML/CSS DOM 结构，拼装于 `2048x2048` 的 `Page` 容器内，通过 `<canvas content="drawable">` 与 `GPUQueue.prototype.drawElementImageToTexture` 直接将 DOM 像素拷入 WebGPU `texture_2d_array` 图集；拷贝完成后立即将 `Page` 置为 `content-visibility: hidden` 并移除 `drawable`，静止卡片每帧对浏览器的样式、布局与绘制开销降为 `0`。
- **全画布单次实例化绘制（Instanced Draw）**：相机平移与缩放完全不触碰任何 DOM 样式，每帧由 `CompositeRenderer` 通过 1 次实例化绘制画出视口内全部卡片，并在片元着色器中利用偏导数 `dpdx/dpdy` 执行最高 `4x4` 自适应超采样滤波消除缩小闪烁。
- **多级 LOD 与硬帧预算调度**：第 0 层常驻 `1/16` 永不淘汰缩略图，中景按 2 的幂次比例复用快照，近景（`>2x` 设备像素比）将单卡用 `moveBefore` 拎至独立 Page 按 `512x512` 瓦片从视口中心向外渐进补清；每帧严格限制光栅化耗时与调用预算（如 `6ms / 12 calls`），保证相机输入恒定满帧。
- **MV3 天然兼容**：全链路无 WASM、无 `eval()`，完全符合 Chrome / Edge Manifest V3 扩展页面默认 CSP 规范。

### 3. Edge Beta（CDP）实机测量基线

在 macOS（Darwin 24.6.0）运行中的 **Microsoft Edge Beta `159.0.0.0`**（Bookmark Canvas `v1.5.0` 扩展真实画布页）通过 CDP 实测取得以下基线数据：

- **WebGPU 与 HTML-in-Canvas 支持度**：`navigator.gpu`、`HTMLCanvasElement.prototype.requestPaint`、`getElementTransform`、`getElementImageDefaultSize`、`GPUQueue.prototype.drawElementImageToTexture` 全部为 `true`；当前设备 `maxTextureDimension2D = 16384`、`maxTextureArrayLayers = 2048`。
- **当前真实工作区基线**（永久书签 `1,278` 项 + 临时栏目 `40` 个共 `4,088` 项 + `12` 个空白/组节点 + `14` 条连线）：
  - 页面 V8 JS 堆内存：`39.66 MB`（单页上限 `4,192 MB`）；
  - `chrome.storage.local` 总占用：`3,008.3 KB`（其中 `bcs:backup` 占 `1,314.3 KB`、`bcs:section:*` 共 `955.8 KB`、`bcs:perm:*` 共 `324.2 KB`、`bcs:canvas` 占 `21.3 KB`）；
  - 启动批量读取 40 个 `bcs:section:*` 跨进程 IPC 耗时：`19.3 ms`；单键跨进程读取延迟：`0.7 ~ 4.2 ms`；全量 `JSON.parse` 耗时：`1.2 ms`。
- **重型用户数据规模放大压测**（基于上述真实栏目结构在同页面 V8 内实测）：
  - **10x 重型规模（`400` 个栏目 / 约 `4.1 万` 项 / `8.53 MB` JSON）**：全量 `JSON.parse` 耗时 `15.4 ms`，V8 堆内存增量约 `30 MB`；
  - **25x 极限规模（`1,000` 个栏目 / 约 `10.2 万` 项 / `21.33 MB` JSON）**：全量 `JSON.parse` 耗时 `34.5 ms`，V8 堆内存真实增量仅 `+83.61 MB`（不足单页上限的 `2%`）。

---

## 二、核心架构决策与三条工程红线

```mermaid
flowchart TB
    subgraph Storage["数据与存储层（保持不动）"]
        BCS["storageBCS_core.js / IndexedDB"] --> MEM["CanvasState 全量 JSON 常驻内存"]
    end

    subgraph Engine["独立 TS 渲染引擎包（tools/build-gpucanvas/）"]
        CAM["外部受控 Camera 接口"] --> PLAN["Planner（多级 LOD + 帧预算 + 动态 zIndex）"]
        PLAN --> PAGES["Pages（2048 合批 + lift 放大独享 + LRU DOM 静默池）"]
        PAGES --> RASTER["Rasterizer（drawElementImageToTexture）"]
        RASTER --> ATLAS["WebGPU Atlas（Layer 0 永驻缩略图 + GPU 拷贝零闪烁回收）"]
        ATLAS --> COMP["CompositeRenderer（单次 Instanced Draw + WGSL 语义低细节标题 + 网格）"]
        LIVE["双焦点 Live 穿透层（悬停交互 + 跨卡拖拽目标激活）"] --> PAGES
    end

    subgraph App["存量原生 JS 业务层（Bookmark-Canvas-main）"]
        INPUT["现有触控板预测 / 滚轮 / 快捷键管线"] -->|setCamera| CAM
        CARDS["永久栏目 / 临时栏目 / TipTap 空白卡 / 卡片组"] -->|addNode / updateNode / setNodeMeta| Engine
        EDGES["连接线交互层 & 套索框选"] -->|addCameraListener / screenToWorld| CAM
    end

    MEM --> CARDS
```

### 红线 1：存储协议与 JS 内存全量常驻保持不动（守住妥协八、妥协十）

- **不做 JSON 数据级按视口懒加载**：实测 `10 万条` 书签纯 JSON 仅占 `83.6 MB`，而按视口卸载 `items` 会引入全量保存误覆写空壳丢数据的致命风险，并迫使上百处同步遍历（跨卡拖拽、批量剪切粘贴、全局溯源、目录树、搜索切片）退化为异步跨进程读取。
- **顺手消除导出备份读取峰值**：修复 `storageBCS_core.js` 中 `__buildExportSandbox` 调用 `__bcsStorageGetAll()`（`storage.get(null)`）连带拉取 `bcs:backup` 备份槽的问题，改为按需读取有效业务键。

### 红线 2：严格区分新引擎 TS 管线与存量业务原生 JS（守住妥协七）

- **不打包重写存量 `189,195` 行原生业务 JS**：保持 `history.html` 现有多脚本直出结构，确保 `tools/build-tiptap-bundle/tests/` 下通过提取源码顶层函数运行的 50+ 个自动化单测 100% 存活。
- **新引擎独立采用严格 TypeScript 管线**：完全对齐 `tools/build-pele/` 与 `tools/build-tiptap-bundle/` 模式，新建 `tools/build-gpucanvas/`：
  - 使用 TypeScript（`strict: true`）+ `@webgpu/types` + `html-in-canvas.d.ts` 编写引擎源码，`tsc --noEmit` 强校验缓冲区偏移与 WebGPU 状态；
  - 复用仓库已有的 `tools/build-tiptap-bundle/node_modules/esbuild` 输出单文件 IIFE 产物至 `Bookmark-Canvas-main/history_html/vendor/canvas-gpu-engine.bundle.js`（挂载 `window.CanvasGpuEngine`），同步生成 `.d.ts` 供主工程 `jsconfig.json` 提供编辑器类型提示。

### 红线 3：浏览器基线锁死 157+，保留关硬件加速自动兜底

- 在 `Bookmark-Canvas-main/manifest.json` 声明 `"minimum_chrome_version": "157"`，使低版本 Chrome / Edge 自动停留在旧版扩展，157+ 用户直享原生 `HTML-in-Canvas` + WebGPU。
- 当极少数用户手动关闭浏览器“使用图形加速”导致 `supportsGpuCanvas()` 返回 `false` 或 `requestAdapter()` 失败时，引擎自动降级至同一套 API 契约下的轻量 DOM 容器后端（离屏节点自动施加 `content-visibility: hidden`）。

---

## 三、`tools/build-gpucanvas/` 定制引擎详细设计（6 大核心改造）

原版 `gpucanvas` 面向静态展示型组件设计，无法直接作为黑盒三方库插入。我们在 `tools/build-gpucanvas/src/` 中提取其 `core/`、`gpu/`、`dom/` 精髓，并实施以下 **6 项针对性引擎改造**：

### 1. 剥离玩具输入层，改为外部 Camera 完全受控模式

- **原版局限**：`src/core/input.ts` 在画布表面无条件 `preventDefault()` 拦截全部 `wheel` 事件用于平移，并写死左键拖空白平移、Shift 框选，与 Bookmark Canvas 的快捷键体系、触控板连续换向预测器（`__createCanvasTouchpadPanPredictor`）、空白处左键直接套索框选及卡片内垂直滚动冲突。
- **定制方案**：
  - 移除引擎内部默认 `bindCameraInput` 绑定；
  - 由 `bookmark_canvas_module.js` 现有的滚轮、触控板捏合、预测器、空格/Ctrl 拖拽、定位动画与滚动条计算最终 `(panX, panY, zoom)`，统一通过 `engine.setCamera({ x, y, zoom })` 驱动渲染（注意统一坐标定义：核对现有 `translate3d(panX, panY, 0) scale(zoom)` 与引擎 `camera.x = -panX / zoom` 的精确换算工具函数，保证存档锚点、`visibleRange` 与旧版坐标 100% 兼容）。

### 2. 引入动态 `zIndex` 与分组渲染序

- **原版局限**：`BaseNode` 仅按 `addNode` 插入顺序绘制和命中，不支持动态调整前后遮挡。
- **定制方案**：
  - 为引擎节点增加 `zIndex: number` 属性及 `engine.setNodeZIndex(el, zIndex)` / `engine.bringToFront(el)`；
  - 确立三层标准渲染序：**卡片组底框（Card Group，`zIndex` 底层段） < 普通永久/临时/空白卡片（中层段） < 置顶卡片 / 当前选中或拖拽中卡片（顶层段）**；
  - `Planner` 收集可见节点与 `CompositeRenderer` 组装实例缓冲时按 `(zIndex, insertOrder)` 升序排列，`nodeAt` 碰撞检测按逆序命中顶层节点。

### 3. 双焦点 `Live` 穿透机制（解决跨卡片拖拽书签与外部拖入）

- **原版局限**：`src/gpu/live.ts` 在鼠标按下期间（`event.buttons !== 0`）冻结 `pick()` 锁死起点卡，且在相机移动时（`cameraMoved()`）清空激活节点 `120ms`，导致无法将书签从 A 卡拖入 B 卡文件夹，也无法边滚轮平移画布边拖拽。
- **定制方案**：
  - 新增 `engine.setInteractionMode('normal' | 'card-drag' | 'item-drag')` 与 `engine.setDropTargetAt(screenPoint)`；
  - 当处于**书签/文件夹跨卡拖拽**（`pointer_drag.js` 或原生 HTML5 外部 URL `dragover`）时，每帧按指针屏幕坐标反算世界坐标命中目标卡片，**同时保持【拖拽源卡片 Page】与【当前悬停目标卡片 Page】处于 `drawable` 置顶钉住（pinned）与 `updateElementGeometry` 碰撞对齐状态**；
  - 暴露高速同步几何查询 `engine.getElementAtWorld(worldPoint)`（必要时临时解除目标卡片 `content-visibility` 测量精确行框），使跨卡悬停自动展开文件夹、插入指示线定位与拖拽滚轮滚动画布完全无缝工作。

### 4. 卡内高频滚动高清直通与卡片全屏兼容

- **原版局限**：放大阅读时（设备缩放 `>2x`），`Planner.planDetail` 会将 `150ms` 内发生变化的卡片视为动画态，强制降级为 `0.5x` 半分辨率模糊预览，停手后才恢复高清瓦片；在卡片内滚动长书签树或 TipTap 打字时会出现“一滚就糊、停手才清”的现象。
- **定制方案**：
  - 监听卡片内部滚动（`scroll` 捕获事件标记 `node.dirty = true` 以同步画面更新）；
  - **静止交互直通策略**：当画布相机处于静止态（未平移/缩放）且用户正在单张聚焦/悬停卡片内滚动书签树或编辑 TipTap 时，禁止 `planDetail` 降级为 `0.5x` 模糊预览（保持 `1x` 设备像素清晰瓦片更新，或将该单张活跃交互卡片临时置于原生 DOM 交互层直出，一旦相机开始移动/缩放立即无缝切回 GPU 图集帧）；
  - **卡片全屏最大化兼容**：进入 `canvas-node-maximized` 全屏状态时，调用 `engine.setSuspended(true)` 暂停底层 WebGPU 合成循环，全屏卡片按现有原生 DOM 全屏布局渲染，退出全屏时恢复画布合成。

### 5. GPU 原生「语义低细节视图（`#序号 + 标题`）」与背景点阵网格

- **核心产品诉求**：书签卡片内容以 `13px~15px` 列表文字为主，缩放到小比例（如 `<35%`）时即使真实缩略图不卡，肉眼也无法分辨细小文字。必须保留现有的 **「回」字主题色蒙版 + 反向放大补偿的 `#序号` 与两行居中大标题**（及卡片组大标题），但绝不能再用改卡片内部 DOM/CSS 的旧方式实现（否则跨阈值会触发全量重拍卡顿）。
- **定制方案**：
  - **元数据注册**：通过 `engine.setNodeSemanticMeta(el, { badge: '#1', title: '栏目标题', accentColor: '#2563eb', variant: 'section' | 'md' | 'group' })` 在卡片创建、改名、改色、改序号时同步轻量元数据（不再往卡片内部塞 `.temp-node-low-detail-overlay` DOM）；
  - **文字图集槽（Label Slot）**：使用单个复用的离屏 2D `<canvas>`（`OffscreenCanvas`）按最大补偿字号（`52.5px`，2 行自动换行省略）将 `#序号 + 标题` 绘制并上传至 Atlas 固定层（单卡仅在改名/创建时画一次，耗时 `<0.1ms`）；
  - **WGSL 着色器原生合成**：
    - 当 `zoom` 低于用户设定的低细节阈值时，`CompositeRenderer` 在片元着色器中直接用圆角矩形 SDF 画出 `inset: 16px` 的「回」字染色蒙版（`md` 空白卡与 `group` 按各自样式分支处理），并在顶点着色器中按 `min(1.0 / view.zoom, 3.5)` 实时反向缩放标题贴图矩形；
    - 进出阈值区间时直接在着色器内做 `smoothstep` 透明度连续渐变——**5,000 张卡片同时丝滑过渡耗时 `<0.1ms`，零 DOM 修改、零波纹延迟、彻底根治临界区振荡闪烁**。
  - **GPU 背景点阵网格**：将画布圆点网格直接合并入 WebGPU 背景清屏 Pass（受网格开关、间距与主题色 Uniform 控制），省去独立 `.canvas-grid-layer` DOM 图层合成。

### 6. 重型用户“留图卸树（Texture-Backed LRU）”DOM 池与显存分级

- **重型 DOM 内存防护**：
  - 保留单卡内部文件夹折叠与根列表分页懒加载（`LAZY_LOAD_THRESHOLD` / `loadMoreRootItems`），确保任意单卡 `drawElementImageToTexture` 光栅化耗时 `<2ms`；
  - 保留 TipTap 富文本编辑器“双击编辑挂载、失焦转静态 HTML 后立即销毁 ProseMirror 实例”的机制；
  - 在引擎层内置 **LRU 树 DOM 容量池**（默认上限如 `100` 张已展开内部树的卡片）：当画布卡片总数超过上限时，对最久未访问的离屏且已拥有有效 GPU 缩略图/贴图的卡片，**临时屏蔽 `MutationObserver` 脏标记，静默卸载其内部 `.bookmark-tree` 子树释放 Blink C++ DOM 内存，同时完整保留其在 GPU 图集中的画面贴图与语义标题贴图**；仅当镜头拉近需重拍高清瓦片或指针悬停交互时，回调 `onHydrateNode(el)` 按需瞬时恢复树 DOM。
- **GPU 显存（VRAM）分级与后台回收**：
  - 摒弃原版固定 `4096x4096x5`（单实例 `320 MiB`）的写死参数：
    - **主标签页（`page`）**：默认 `4096x4096`，初始按需分配层数（`3~4` 层，约 `192~256 MiB`）；
    - **侧边栏（`sidepanel=1` 窄视口）**：限制为 `2048x2048 x 3` 层（仅 **`48 MiB`** 显存）；
  - 联动 `history.js` 现有的 `foregroundActivePort` 生命周期（`runnable` / `frozen`）与 `document.visibilityState`：当页面长期切入后台冻结时，可释放非固定层高清瓦片缓存，切回前台时依托第 0 层缩略图瞬时显示并渐进补清。

---

## 四、主工程切换范围与新旧代码清扫对照表

### 1. 新增与修改文件清单

| 路径 | 变更性质 | 核心职责说明 |
| :--- | :--- | :--- |
| `tools/build-gpucanvas/` | **新增目录** | 定制 WebGPU + HTML-in-Canvas 引擎 TS 源码、`tsconfig.json`、`build.js`（调用现成 `esbuild` 产出 IIFE 与 `.d.ts`）及引擎单测 |
| `jsconfig.json` | **新增文件** | 仅用于 IDE 类型提示（关联 `canvas-gpu-engine.d.ts`，不改变任何运行时构建） |
| `Bookmark-Canvas-main/manifest.json` | 修改 | 增加 `"minimum_chrome_version": "157"` |
| `Bookmark-Canvas-main/history_html/vendor/canvas-gpu-engine.bundle.js` | **新增产物** | 编译生成的零依赖 WebGPU 画布引擎单文件包 |
| `Bookmark-Canvas-main/history_html/history.html` | 修改 | 在 `bookmark_canvas_module.js` 之前引入 `vendor/canvas-gpu-engine.bundle.js` |
| `Bookmark-Canvas-main/history_html/bookmark_canvas_module.js` | **核心重构** | 接入 `CanvasGpuEngine`，替换 `#canvasContent` 变换层，绑定四类节点生命周期与语义标题元数据，统一相机出口并清理旧 DOM 虚拟化/低细节/休眠代码 |
| `Bookmark-Canvas-main/history_html/canvas_groups/card_group_render.js` | 修改 | 卡片组节点挂载、移动、尺寸调整与远景标题接入 `CanvasGpuEngine` 底层 `zIndex` |
| `Bookmark-Canvas-main/history_html/canvas_selection/lasso_and_temp_group.js` | 修改 | 套索框选坐标换算与多选临时编组批量位移接入 `engine.updateNodesBatch` |
| `Bookmark-Canvas-main/history_html/pointer_drag.js` & `bookmark_tree_drag_drop.js` | 修改 | 书签拖拽开启/结束通知引擎切换双焦点 `item-drag` 模式，跨卡目标命中对接引擎 |
| `Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js` | 轻量优化 | 仅修复 `__buildExportSandbox` 中 `storage.get(null)` 误读 `bcs:backup` 的内存峰值，存储协议零改动 |
| `Bookmark-Canvas-main/history_html/bookmark_canvas.css` & `canvas_obsidian_style.css` | 清理瘦身 | 移除已废弃的 DOM 版低细节覆盖层、骨架屏脉冲动画、波纹切换与缩放性能降级选择器 |

### 2. 旧优化机制“彻底删除 vs 严格保留”边界表

| 原有机能模块 | 处置方式 | 原因说明 |
| :--- | :--- | :--- |
| `#canvasContent` `translate3d + scale` 容器变换 | **彻底删除** | 由 `<canvas content="drawable">` WebGPU 实例化合成全面接管 |
| DOM 版缩放低细节（`.temp-node-low-detail-overlay`、清空树 DOM） | **删除 DOM 实现，视觉迁入 GPU** | 远景「回」字蒙版与 `#序号 + 标题` 改为 WGSL + 图集文字槽原生绘制，不再改卡片 DOM |
| 低细节波纹分批切换（`canvas-low-detail-ripple`）与 `safeZone` 巡检 | **彻底删除** | GPU 着色器跨阈值渐变耗时 `<0.1ms`，不再存在切换掉帧与 DOM 残留问题 |
| 视口边缘低细节（`viewportLowDetailEnabled` 3s 降级） | **彻底删除** | 近景视口内所有卡片在 GPU 图集中均保持高清纹理，无需再把边缘卡片降级成色块 |
| 栏目休眠 / 区块休眠（`sectionDormancy` / `blockDormancy`） | **彻底删除** | 引擎 `Page` 在快照入库后自动施加 `content-visibility: hidden`，比手写休眠更彻底 |
| 旧离屏 6s 拆建卡片虚拟化（`canvasVirtualization` / `.temp-tree-skeleton`） | **彻底删除旧状态机** | 替换为引擎内部无感知的“首屏视口优先分帧挂载 + 超 100 卡留图静默回收树 DOM” |
| `zoomPerformanceMode` 缩放临时关动画降级 | **彻底删除** | 缩放全程不触碰卡片 DOM，无需临时剥离类名 |
| **单卡内部书签树折叠与根列表分页（`LAZY_LOAD_THRESHOLD` / `loadMore`）** | **100% 严格保留** | 防止单张含数千书签的卡片在展开拍照时阻塞主线程排版，保证单卡光栅化 `<2ms` |
| **TipTap 编辑器按需挂载与失焦销毁实例（`__cleanupCanvasNodeTiptapInstances`）** | **100% 严格保留** | 卡片非编辑态仅保留静态 HTML 供 GPU 拍照，防止数百个 ProseMirror 实例撑爆 JS 内存 |
| **触控板平滑/连续换向预测、快捷键与跨平台滚轮手势** | **100% 严格保留** | 继续作为画布相机唯一输入源，计算结果直接驱动 `engine.setCamera()` |
| **连接线（Edges）SVG 交互层与连接线工具栏** | **保留交互层，同步引擎相机** | 通过 `engine.addCameraListener` 同步连接线视口变换，无损保留锚点连线、选中高亮与工具栏全部交互 |

---

## 五、分步执行计划（5 个实施阶段）

### 阶段 1：搭建 `tools/build-gpucanvas/` TypeScript 引擎包（独立可测）
1. 初始化 `tools/build-gpucanvas/`（`tsconfig.json`、`build.js`、`README.md`），迁入 `gpucanvas` 的 `core`、`gpu`、`dom` 基础模块并补齐 `@webgpu/types` 与 `html-in-canvas.d.ts` 类型声明。
2. 依次实现 **6 大定制能力**：外部受控 `setCamera`、动态 `zIndex` 排序、双焦点拖拽 `Live` 穿透、静止卡内滚动高清保护与全屏挂起、WGSL「回」字蒙版 + 反向缩放 `#序号 + 标题` + 背景点阵网格、LRU 留图卸树回调与 Tab/SidePanel 显存分档。
3. 执行 `tsc --noEmit` 与 `node build.js` 产出 `Bookmark-Canvas-main/history_html/vendor/canvas-gpu-engine.bundle.js` 及 `.d.ts`，编写引擎纯逻辑单测（坐标换算、`zIndex` 排序、装箱与预算调度）。

### 阶段 2：画布底座替换与四类卡片全量接入
1. 更新 `manifest.json`（`minimum_chrome_version: "157"`）与 `history.html` 脚本引用。
2. 在 `bookmark_canvas_module.js` 初始化 `CanvasGpuEngine` 挂载至 `#canvasWorkspace`，打通 `CanvasState.panOffsetX / panOffsetY / zoom` 与 `engine.setCamera()` 的双向精确映射（确保历史存档视口锚点与定位动画分毫不差）。
3. 将 **永久栏目（主卡与副本）**、**临时栏目**、**空白 Markdown 卡片**、**卡片组（`card_group_render.js`）** 的创建、拖拽移动、`Ctrl+右键` 缩放尺寸、颜色/标题/序号变更、置顶与删除全部切换至引擎节点接口；实现首屏“视口内同步挂载、视口外空闲分帧入图集”队列。

### 阶段 3：打通核心复合交互（跨卡拖书签、套索编组、连接线、全屏与侧边栏）
1. 对接 `pointer_drag.js` 与 `bookmark_tree_drag_drop.js`：拖拽书签/文件夹或外部拖入 URL 时开启引擎 `item-drag` 双焦点模式，验证跨卡片拖入子文件夹、拖到空白处新建临时栏目、拖拽中滚轮滚动画布全部丝滑可用。
2. 对接 `lasso_and_temp_group.js`：空白处左键框选与多卡片批量拖动走 `engine.updateNodesBatch` 零重排更新。
3. 对接连接线层（Section XIV/XV）与滚动条缩略滑块：通过 `engine.addCameraListener` 实时同步连接线坐标与远景连接线文字反向缩放。
4. 验证卡片全屏最大化（含侧边栏 `panel-shell.html` 卡片全屏高频场景）、TipTap 富文本编辑、Pele Mermaid 图表点击放大浮层与右键菜单定位。

### 阶段 4：一次性大扫除与性能设置面板精简
1. 从 `bookmark_canvas_module.js`、`card_group_render.js`、`bookmark_canvas.css`、`canvas_obsidian_style.css` 中彻底移除已废弃的 DOM 版低细节覆盖层、树清空/骨架屏恢复队列、波纹过渡、`viewportLowDetail`、栏目/区块休眠定时器及旧视口拆建虚拟化代码。
2. 精简「性能管理面板（Section XIX）」：保留真正有用户感知价值的设置（如远景语义大标题开关与触发缩放阈值、大数据量树折叠阈值、WebGPU 帧率/图集诊断 HUD），移除过时的三态延迟卸载等妥协开关。
3. 顺手修复 `storageBCS_core.js` 导出沙盒跳过 `bcs:backup` 读取。

### 阶段 5：自动化测试回归与 Edge Beta（CDP）真机验收
1. 更新 `tools/build-tiptap-bundle/tests/helpers/load-canvas-runtime.cjs`（注入 `canvas-gpu-engine.bundle.js` 并移除已删旧虚拟化辅助函数引用），确保全部存量单测与新增画布引擎单测 100% 通过。
2. 在 Edge Beta（159+）中重载扩展，通过 CDP 执行真机全项验收：
   - **渲染与帧率**：从 `5%` 全局鸟瞰到 `400%` 近景连续往返缩放、双指画圈平移，验证全程无闪烁、无白块、帧率稳定；
   - **远景语义可读性**：验证缩小穿过阈值时「回」字主题色蒙版与 `#序号 + 标题` 平滑渐入且清晰可读；
   - **重型压测**：注入 `400~1,000` 个栏目数据，验证首屏秒开、平移缩放满帧、LRU DOM 池将页面 DOM 节点数稳定限制在安全水位内，且主标签页 + 侧边栏双开显存与 V8 堆内存符合预期预算；
   - **全交互回归**：跨卡拖书签、批量剪切粘贴、卡片组嵌套移动、连接线编辑、TipTap + Mermaid 编辑保存、GitHub 导入导出一致性全部正常。
