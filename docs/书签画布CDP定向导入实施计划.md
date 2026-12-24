# 书签画布与书签研究 · CDP 定向导入实施计划

2026-12-24 · 画布 `85718c7` · 书签研究 `e803096` · 第二步已在本地实现，隔离 Edge Beta 完成首轮联合验证，尚未发布

**用户说需求，宿主模型调用工具，目标画布决定落点。** 书签研究通过 Skill 向宿主说明如何调用 CLI 和读取回执。用户无需输入命令或提供源码。

**写入范围限定为非覆盖式导入。** 允许新增成果、为本次成果创建锚点并自动置顶。写入入口只接受新增快照，禁止覆盖、原位合并、删除、移动或改写旧内容。拒绝外部传入的覆盖参数和指向旧对象的写入请求。对已有对象的定位和范围读取仍可用。仅分析、预览、取消或导入失败时不产生锚点与置顶变更。

**位置以目标浏览器此刻的画布为准。** 同步包、历史快照或局部包中的 `.canvas` 可用于研究和识别候选对象。待导入包决定新增内容及组内相对布局。导入前必须到目标页面核对对象身份、实际外框与周边占位，不能把旧坐标当作当前空位。

[AI 协作总计划](书签画布AI协作计划.md)的三步顺序为 CDP 导出、CDP 导入、独立编辑。本文只规划第二步，承接 [78175fc 的导入范围](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/blob/78175fc925f21d1b20bb8db247f85bdb2171f8fe/docs/书签画布AI协作计划.md#L65-L69)。此前未完成的导出测试并入本步验收。输入可由用户直接提供，也可由宿主按[中文](../Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template/AGENTS_template_zh.md)或[英文](../Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template/AGENTS_template_en.md)约束模板准备。官方编辑工具不作为前置条件。

### 0.7.72 安装后复测入口

本地包已完成 Codex、Claude Code 和 DeepSeek Harness 的安装验证。重载画布后，使用 书签研究仓库中的《0.7.72 导入导出联合测试计划》，路径为 `Bookmark-Research/docs/canvas-cdp-0.7.72.md`。01–04 在个人 Edge Beta 只读验证，05–09 转到隔离配置测试新增。剩余项目继续沿用 D1–D6 编号。

### 本地候选版交付记录

画布加载 [BookmarkCanvasImport v1](../Bookmark-Canvas-main/history_html/canvas_import.js)。完整页面上的 `query` 支持 `space`、`locate`、`preview`、`apply`、`status` 和传输分块。书签研究对应 `canvas space`、`canvas locate`、`canvas import` 与 `canvas import-status`。沿用宿主已获授权的本机 CDP 端口与页面选择。需要目视复核时，宿主可用现有 DevTools 截图。坐标计算直接读取实时状态，无需把截图或整包提交给额外模型。

- 当前默认启用独立导入锚点与本页目录临时置顶。回执和锚点使用扩展配置内的本地存储，按请求 ID 分隔。刷新后可查询，清除扩展数据会丢失回执。临时展示与临时镜头锚点不会跨刷新恢复。
- 请求只接受新增快照。使用 `--current` 限制到当前视野，`--keep-view` 同时禁止跳转。已确认预览需同时携带原请求 ID 和预览令牌。页面重载、目标或落点变化时重新预览。状态不明先查回执，不换 ID 重放。
- 输入上限为编码后 64 MiB。大包按 128 KiB 分段，页面验证顺序、长度和 SHA-256。分块会话有效期 60 秒。组包支持画布协议中的文字、组、文件节点与内部连线，缺少依赖或遇到不支持的节点时拒绝。空间搜索有候选上限，找不到已验证的位置时停止。
- 已在离线 Edge Beta 160 临时配置中实测默认落点、视野限制、组内与指定侧、已占位置、过期预览、重试、保存失败、锚点满槽、刷新、再次导出及离线检索。详见书签研究 `docs/canvas-cdp-acceptance.md` 第四轮记录。三个宿主的已安装版本仍需各自验收。个人浏览器和同步目录未参与写入。

## 一、默认路径

> 把这份「论文整理.zip」放到我的画布里。

1. **找页面**。书签研究通过已授权的 CDP 连接查找完整画布页。已有唯一匹配页就复用。没有时按已有发现逻辑打开同一配置的画布，等待加载、镜头恢复和工作区尺寸稳定。多个候选先区分，指定页失效或仅允许复用时不另开、不改投。
2. **找空位**。画布解析输入，计算单卡或整批外框。按实时缩放和平移换算可见矩形，从视野中心向周围寻找能完整放下的空位。无需先导出整张画布、遍历书签正文或让模型估算像素。
3. **新增并保存**。复用手动导入的新增快照逻辑，保留原有内容。明确要求直接导入时内部检查通过即可执行。只要预览时不创建、不移动镜头，取消后不写入。
4. **让用户找到结果**。保存成功后沿用现有定位能力跳到新增栏目、文字卡或整组。用户要求保留视野时不跳转。模型根据回执说明名称、数量、实际位置、锚点与置顶结果。创建锚点、专用导入锚点和自动置顶都在本期范围内，默认行为建议见第五节。

**视野太满时**，优先找当前视野内的其他留白。未指定位置且允许跳转时，可选择最近的已验证视野外空位，保存后定位并说明实际位置。明确说「就在这里」、要求不跳转或没有可验证的空位时，报告冲突并提供备选。禁止用提高层级遮住旧卡来代替避让。

## 二、需要复用的接口

以下是现有代码入口。页面内部函数由画布负责调用。书签研究只依赖扩展发布的稳定接口，用户无需下载源码或让宿主临时拼装页面脚本。

| 环节 | 现有入口 | CDP 需要补的部分 |
|---|---|---|
| 目标页发现 | 书签研究 [`canvas_discovery.resolve`](https://github.com/Browser-bookmark-hub/Bookmark-Research/blob/main/src/canvas_discovery.py#L201) 和 [`run_canvas`](https://github.com/Browser-bookmark-hub/Bookmark-Research/blob/main/src/canvas_cdp.py#L216) | 复用连接、打开与复用规则。现有就绪检查验证只读 v1，还需检查导入能力和页面身份 |
| 右键「此位置导入」 | [`showBlankAreaContextMenu`](../Bookmark-Canvas-main/history_html/bookmark_tree_context_menu.js#L21257) 将 `canvasPosition` 和 `forceSnapshot: true` 传给 `showImportDialog` | 复用参数和下游逻辑，直接传数据，不弹文件选择器。默认不传坐标，画布按实际视野选点 |
| 单文件 | [`importHtmlBookmarks`](../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js#L2952)、[`importJsonBookmarks`](../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js#L3170) | 复用树结构解析、身份分配、栏目创建及保存。接收 `ok`、`count`、`section`，复核自动尺寸调整后的真实边界 |
| 文字卡 | [`createMdNode`](../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js#L17694) | 创建已有正文的空白栏目，核对网格吸附。取得 ID 后还要确认保存完成 |
| 局部包 | [`parseCanvasPackageForTransfer`](../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js#L5818) 接受 ZIP 文件或相对路径文件集，[`importParsedCanvasPackageForTransfer`](../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js#L5833) 调用 [`__processImportedPackage`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L6168) | 固定 `snapshot`，通过 `importMeta.canvasPosition` 传位置，明确 CDP 来源。当前包装层只返回成功与模式，需补回新增 ID、外框及映射 |
| 视野与避让 | [`__resolveCanvasImportPlacement`](../Bookmark-Canvas-main/history_html/transfer_AI_sync/import-export-transfer-feature.js#L2303)、[`calculateUnifiedCanvasImportPlacement`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L5780) | 复用视口换算、尺寸、卡片及连线避让。补齐视野内候选与组内边界检查，预览和执行共用计算 |
| 保存与找回 | [`__persistCanvasImport`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L6128)、[`locateCanvasImportResult`](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L6067) | 复用失败清理、栏目和卡片组定位。归并各路径已有的跳转，允许关闭自动定位。按 ID 回查，区分保存结果与定位结果 |
| 永久与临时锚点 | [`addManualAnchorFromCurrentViewport`](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L6875)、[`addTempAnchorFromCurrentViewport`](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L6962) | 复用镜头、空槽、重复视野和容量检查，读回实际槽位。专用导入锚点需新增独立存储和定位入口 |
| 自动置顶 | 目录 [`isEntityPinned` 与 `toggleEntityPin`](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L3262)、[画布置顶逻辑](../Bookmark-Canvas-main/history_html/bookmark_canvas_module.js#L36395) | 区分目录与画布置顶。按新增 ID 检查并确保已置顶，禁止直接重复切换。组操作限制到本批对象，避免按几何范围连带旧成员 |

**现有避让的三个例外**　[默认路径](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L5988)尝试中心、右侧和下方，可能跳过视野内其他留白，最终还会返回未经确认的保底位置。[指定坐标](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L5969)被占时也可能退回原点位。[已有卡片组](../Bookmark-Canvas-main/history_html/storageBCS/storageBCS_core.js#L5880)通常被当作障碍。CDP 路径须复核最终矩形，必要时返回无空位。组内放置只允许目标组及其祖先包含新增内容，继续避开成员、未指定子组及其他障碍。保持原手动入口兼容。

## 三、宿主模型如何调用

书签研究提供面向宿主模型的独立导入命令，画布提供有版本号的新增入口。下表使用本地候选版命令，已发布的旧版需分别核对研究 CLI 和画布页面能力。现有 [`BookmarkCanvasResearch.query` v1](../Bookmark-Canvas-main/history_html/canvas_research.js#L179) 保持只读，`canvas ingest` 继续用于导出结果在研究端入库。

| 用户自然语言请求 | 宿主模型内部调用示例 |
|---|---|
| 「把这份资料导入画布」 | `br canvas import 论文整理.zip` |
| 只看组内能否放下 | `br canvas import 论文整理.zip --inside GROUP_ID --preview` |
| 放在已有栏目右边 | `br canvas import 教程.json --near CARD_ID --side right` |
| 导入后创建专用锚点并自动置顶该组 | `br canvas import 论文整理.zip --anchor import --pin directory` |
| 保存为永久锚点或临时锚点 | `br canvas import 教程.json --anchor manual` 或 `--anchor temporary` |
| 精确坐标，保留视野 | `br canvas import 资料.html --x 1200 --y 800 --keep-view` |

表中省略已授权连接和目标页参数。命令行可复用已有本机端口路径。只有宿主 DevTools 工具时，由宿主调用同一个页面入口。需分别验证工具能否可靠传入文件内容。只读导出成功不能证明反向传输也可用。

- **传入**。本地路径由宿主读取。传文字、书签 JSON、Netscape HTML、局部 ZIP 或相对路径文件集。小文件一次传，大文件分块并校验顺序、长度和摘要。禁止将用户文件插入可执行脚本或把整包塞入模型上下文。检查数量、大小、解包上限、重复路径、越界和缺件。能力不足时保留文件，提示手动拖入或「此位置导入」。
- **预检**。绑定目标页、文件摘要与落点范围，返回将新增的类型、数量、实际外框、转换、冲突、锚点类型及置顶范围。校验引用、连线端点与依赖。只分析或预览时不写入。用户要求先看预览时，等用户确认后执行。
- **执行**。使用本次请求 ID，再核对目标是否存在、页面是否切换、输入与占位是否改变。过期预览重新计算，不能静默扩大范围。保存失败时清理本批并复查。传输中断不得形成半包。
- **回查**。返回请求 ID、保存状态、主对象类型与 ID、新旧 ID 对照、数量、实际边界、定位状态及警告。回执丢失先按请求 ID 查结果，已保存则返回原结果，状态不明时先核实。用户主动再复制一份使用新请求 ID。定位、锚点和置顶分别记录完成、复用、跳过或失败及原因。仅补做未完成的步骤，不重放已经保存的导入。

**只新增**　栏目 JSON / HTML 导入为临时栏目，按输入格式保留层级、顺序与元数据。整组统一平移，保留相对位置、嵌套组和内部连线，已有外组包围所有成员时复用。局部包里的永久栏目按快照语义转为临时栏目，副本需解析包内主体依赖。独立统计账本拒绝导入，包内只读账本忽略并提示。排除永久树修改、原位更新、覆盖恢复、账本回灌和 GitHub 同步。仅索要文件时不连接画布执行导入。

## 四、用户指定位置时

只读分析可识别已有锚点和置顶对象。导入要使用目标实时外框，重名时列出目录路径。指定先跳转时复用[目录定位](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L4010)或[组定位](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L3971)，等镜头稳定后重读视野。只说「跳过去」不导入。

| 用户表达 | 规则 |
|---|---|
| 「放在这里」 | 当前可见矩形是硬边界，整批须放得下。引用选区时核对选中对象 |
| 「在论文卡附近」 | 离目标外框近的可用位置优先，指定方向时限定在该侧。置顶只辅助识别目标 |
| 「放进这个组」 | 目标组内部是硬边界，无空位时不挪原卡、不扩组、不退到组外 |
| 「放到第二个锚点那里」 | 读取目标页[已有的永久或临时锚点](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L9840)，按类型核对槽位和[当前可见范围](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L6027)。锚点缺失或被替换时停止并重新确认目标 |
| 「放在这个坐标」 | 坐标指整批左上角。占用或网格吸附导致无法精确满足时，报告差异并提供备选 |

## 五、实时复核与找回结果

- **包与页面不同步**。例如包里「论文」卡在左边，用户已在浏览器中把它移到右边。宿主按类型、ID 和路径核实目标，画布以右边的实时卡片为参照。原卡已删除、同名卡 ID 不同或目标配置不符时停止，返回最少候选，不能凭旧坐标或同名自动替代。
- **预览后页面又变了**。写入前再查目标、组边界、锚点和候选区域。变化影响落点时废弃旧预览，重新计算。用户确认过的预览若有实质变化，展示新结果再确认。明确要求某个区域时不自动退回默认位置。
- **保存后找回**。按本批新 ID 调用现有定位入口。回执把保存和定位分开报告，刷新后仍可用 ID 查询。定位失败只重试定位，不再创建一份。

### 保存后新增锚点与自动置顶

**落点和找回分开处理。** 「放到第二个锚点范围内」使用已有锚点决定位置。「给这批成果建个锚点」在保存成功后为新内容建立入口。两者可以同时使用。宿主按用户意图与导入偏好选择，同一批处理一次。

| 本期能力 | 行为与边界 |
|---|---|
| 永久锚点 | 在空槽新增，已有相同镜头时复用并报告。槽满时保留全部旧槽，说明未新增的原因，不覆盖用户已有名称或镜头 |
| 临时锚点 | 限当前页面，刷新后清空。复用现有容量和全屏限制，不改全局设置。使用当前镜头创建锚点前，先确认镜头已稳定并覆盖新增内容。要求保留视野且当前镜头不匹配时不记录错误镜头 |
| 专用导入锚点 | 建议按目标配置、画布和本次请求 ID 单独保存，记录新增主对象 ID 和整批外框。可从导入提示或目录返回本次成果，不占用手动或临时槽位。刷新后按 ID 重算实际位置，目标已删除时提示失效，不跳到旧坐标。不同批次互不覆盖 |
| 自动置顶 | 只对本批新增目标生效。单卡置顶该卡，整组优先置顶新增外组，禁止置顶承接导入的已有父组。目录置顶便于找回，画布置顶按需启用。保留已有置顶及相对顺序。重试不能取消置顶或重复添加 |

**低干扰默认建议**　保存后自动建立专用导入锚点，并在本页目录顶部临时置顶本批入口，关闭或刷新后临时展示消失。专用锚点仍可找回。永久或临时镜头锚点、正式目录置顶与画布置顶均可按用户意图或偏好自动启用。临时展示不写入[持久化置顶列表](../Bookmark-Canvas-main/history_html/canvas_sidebar_directory.js#L43)，不计入用户主动置顶的分析。以上默认策略可调整，非覆盖边界始终生效。

**分步回执**　保存后再次核对目标页及本批新增 ID，附加操作只接受本次回执中的对象。锚点或置顶失败时保留已成功导入的内容，报告未完成项。回执应包含可定位的对象 ID、锚点类型与标识、置顶对象及有效期。已完成的操作重试时复用回执，不恢复用户后来手动取消的置顶。

## 六、开发顺序与联合验收

| 交付顺序 | 验证任务 |
|---|---|
| 先打通默认路径 | 以单份栏目 JSON 为样例，分别复用已有页、自动打开目标画布。省略坐标，当前视野避让，成功后定位，刷新后查到同一对象 |
| 补齐输入与指定位置 | 文字卡、HTML、局部文件夹与 ZIP。覆盖目录相邻、组内外、指定坐标、已有永久锚点、无空位、整组平移、预览取消和保留视野 |
| 验证失败与找回 | 以旧包对照已移动、缩放或删除对象的实时画布。测预览后占位变化、分块中断、保存失败、回执丢失、重复请求与定位失败 |
| 验证锚点和自动置顶 | 分别测永久、临时、专用锚点，检查目录及画布置顶、旧组内新增、跨批次和重试。覆盖刷新、满槽、镜头未就绪、定位失败和用户取消置顶 |
| 同一次联合验收 | 执行 Bookmark-Research [验收计划第四轮 D1–D6](https://github.com/Browser-bookmark-hub/Bookmark-Research/blob/main/docs/canvas-cdp-acceptance.md)。D1–D3 补测未完成的导出、重复采集、快照、离线查询与大文件。D4–D6 接续同一批样例，导入、保存、刷新并再次导出核对 |

个人 Edge Beta 只做已授权读取。写入与故障测试使用隔离样例，不同步到真实仓库。以实际安装的两个候选构建验收，分别记录宿主、连接方式、回执和阻塞。无需为本次测试先开发编辑模块。
