# Roadmap and Architecture Outlook

> Positioning: Key evolution directions and trade-offs memo (not a committed implementation schedule).

---

## 1. Canvas Architecture & Performance Evolution

- **From DOM Virtualization to Shell-vs-Payload Memory Separation (Viewport-Driven JS Heap & BCS):**
  - **Current Bottlenecks:** Off-screen DOM pruning (`lowDetailDomPruned`) and virtualization are in place, yet `__loadCanvasTempStateBundleFromBcs()` in `storageBCS_core.js` still reads every `bcs:section:<id>` shard at startup; `bcs:canvas` lacks lightweight shell summaries (`title`, `label`, `itemCount`), and over a hundred call sites across `bookmark_canvas_module.js`, `canvas_sidebar_directory.js`, `search.js`, and `history.js` iterate `CanvasState.tempSections` synchronously (fallback saves, search slice updates, directory tree, provenance, exports), assuming all `items` stay resident in memory.
  - **Key Directions:**
    - Store minimal shell metadata (`title`, `label`, item counts) alongside canvas layout so initial load renders zoomed-out outlines, edges, and the sidebar directory immediately without reading off-screen shards;
    - Leverage the existing `__loadTempSectionsFromBcs(sectionIds)` loader to stream `items` into memory by viewport, clear both DOM and JS references for GC after prolonged idle off-screen time, and strictly guard save paths so unloaded shards never overwrite disk;
    - Route cross-section queries (search, global tags, provenance, visit stats) to IndexedDB indexes rather than scanning full in-memory section arrays.
- **Temporary-Section Storage Protocol / Schema Evolution (Validated Reference Implementation Shelved, Not Scheduled):**
  - **Current Bottlenecks:** The legacy serialized shapes of temporary-section source JSON — empty `url` on `folder` nodes and empty `children` on `bookmark` nodes — remain untouched per [Compromise 8](LIMITATIONS_AND_COMPROMISES.md); the main branch does not perform destructive sanitization or runtime migration.
  - **Key Directions:** The experimental branch `feat/experimental-schema-v3-sanitization` already holds a complete validated implementation (schemaVersion 5→6 migrator, conditional field assignment across 6 serializers, import-path normalizers, runtime guards and startup-timing protection, automated tests — see the Commit records in Compromise 8). If user data stock and ecosystem conditions ever justify a protocol upgrade, it can serve as the review baseline instead of rework from scratch; any upgrade window must be reviewed jointly with the full serialization surface: import/export, GitHub Push/Pull, backup slots, clipboard history, and cross-type conversion.
- **Canvas Element Creation-Time Provenance:**
  - **Current Bottlenecks:** `.bcs` aligns with the Obsidian JSON Canvas format, whose node schema carries no creation-time field; in-memory `createdAt` is dropped on load by the whitelisted node reconstruction and cannot survive session round-trips; temporary sections only carry day-level dates encoded in IDs (legacy and externally imported items may lack this format); card groups, edges, and blank cards have no reliable timestamps — preventing capabilities like search time-filtering from extending beyond bookmark mode into card mode.
  - **Candidate Paths:**
    - A. In-format timestamp fields: self-consistent across import/export and machine migration, but touches Obsidian round-trip fidelity, import/export, and numerous serialization entry points — an invasive surface of the same shape as Compromise 8, requiring equal caution;
    - B. External time ledger (preferred direction): following the non-invasive pattern of pin keys (`bcs:sidebar:directory_pinned_keys`) and the visit-stats ledger, independently store `node id → creation time`, written at creation, backfilled with first-seen-time approximation for existing stock, lazily cleaned after deletion; zero format pollution and zero migration risk, at the cost of not traveling with export packages — it can instead ship as a read-only projection within the "spatio-temporal context" export, sharing the same carrier as visit heat, wake/active-time stats, anchor viewports, and pin/collapse states already planned in the long-term roadmap.
      - **Multi-Browser / Multi-Profile Push Overwrite Caveat (Evaluate When Scheduled):** Runtime statistics ledgers currently stay strictly local to each browser instance and do not enter import/export or GitHub Push/Pull packages. When the read-only spatio-temporal context file is eventually wired into GitHub Push, multi-browser (e.g., Chrome + Edge) and multi-profile push interactions against the same remote directory must be designed carefully: naive single-file overwrites would thrash stats across browsers, while naive per-instance files risk orphan accumulation across reinstalls/profile resets and conflict with remote directory cleanup. Defer concrete merge/reconciliation vs. isolation/cleanup design until that long-term feature is scheduled.
  - This provenance is the shared prerequisite for extending search time-filtering from bookmark mode to card mode, and for derived "oldest/newest content time" displays on card groups.
- **Low-Detail Zoom-Threshold Flicker Mitigation:**
  - After zooming out into low-detail mode and triggering DOM pruning, repeatedly pausing and oscillating across the zoom threshold (roughly 40%–50%–100%) can trigger repeated prune/restore flicker.
  - Introduce explicit enter/exit zoom hysteresis and coordinate prune/restore timers with active zoom keyframes.
- **Canvas Rendering Engine Overhaul & Modular Boundaries (WebGPU + `HTML-in-Canvas`):**
  - **Rendering Engine Replacement:** Build a customized bottom-layer rendering engine in `tools/build-gpucanvas/` based on the WICG `HTML-in-Canvas` standard shipped in Chrome / Edge 157+ (`<canvas content="drawable">` + `drawElementImageToTexture` + `updateElementGeometry`) and [gpucanvas](https://github.com/berkantay/gpucanvas) (v0.6+, MIT, zero-dependency TypeScript + WebGPU atlas pipeline). Replace the `#canvasContent` CSS-transform compositor layer, DOM-unloading low-detail hacks, and viewport DOM teardown/rebuild cycles with single-pass WebGPU instanced drawing, multi-tier texture atlases (pinned thumbnail layer + zoomed-in tiles), and GPU-native semantic zoom overlays (tinted inset frame + vertex-shader counter-scaled `#badge + title`), eliminating multi-card zoom jank and threshold flicker ([Limitation 7](LIMITATIONS_AND_COMPROMISES.md));
  - **Memory & Storage Boundaries:** Keep storage protocols and full in-memory JSON residency unchanged per [Compromise 8](LIMITATIONS_AND_COMPROMISES.md) and [Compromise 10](LIMITATIONS_AND_COMPROMISES.md) (measured on Edge 159: 1,000 sections / ~102k bookmark items add only ~`83.6 MB` V8 heap), while guarding heavy-user DOM memory via per-card tree lazy-loading, TipTap blur teardown, and a texture-backed silent LRU DOM pool alongside tiered Tab vs. Side Panel VRAM budgets;
  - **TypeScript Pipeline Boundary:** Uphold [Compromise 7](LIMITATIONS_AND_COMPROMISES.md) against a high-risk wholesale bundler/TS rewrite of the ~189k lines of legacy vanilla JS scripts; run a strict TypeScript pipeline (`tsc --noEmit` + `esbuild` outputting `history_html/vendor/canvas-gpu-engine.bundle.js` and `.d.ts` declarations) exclusively for the isolated `tools/build-gpucanvas/` engine subsystem. See [WebGPU画布渲染引擎移植与改造实施计划.md](WebGPU画布渲染引擎移植与改造实施计划.md) for the full implementation plan.

---

## 2. External Research Direction (Top Priority: Bookmark-Research & Ecosystem)

- **Why External Analysis Comes First (Pragmatic Compromise):**
  - Export (`.canvas` / JSON / snapshots) and GitHub Push/Pull are already deeply built out in the extension. Delegating analysis to external hosts over exported or pushed packages delivers the highest capability-to-effort ratio without building an in-extension Agent harness.
- **Primary Carrier & Multi-Host Support:**
  - Anchored by the standalone companion plugin [Bookmark-Research](https://github.com/Browser-bookmark-hub/Bookmark-Research) (Skill + local MCP + CLI), targeting and validating four Agent hosts: **Codex, Claude Code, DeepSeek Harness (dsh), and Pi**;
  - Evolution path: **standalone Skill → Skill + local MCP aggregation → Agent Plugin bundling multiple Skills/MCPs**; bundled `AGENTS.md` files also assist GitHub connectors and web-side research tools.
  - Ecosystem roles: `Bookmark-Canvas` (primary workspace & destination) + `Bookmark-Research` (external read-only research layer) + `Bookmark-Record-Recommend` (time/behavior & Push & Analyze data support, prioritized over backup) + `Bookmark-Backup` (snapshots, change audit, and web-archive support).
- **Standard exports** describe what the user saved and how it is organized. A permanent or temporary section exported from its context menu provides a bookmark tree in JSON or HTML. For a full canvas, card group or box selection, the manual ZIP combines section JSON with the `.canvas` file to preserve the included card text, descriptions, groups, positions and connections. A standalone tree cannot establish canvas layout.
- **External spatiotemporal context exports** describe where items appear and how they were used. The information view, search results and bookmark or folder context-menu information exports provide details and available location references. Usage trends provide daily values for a chosen period. Records & Tracking exports include active tracking, rankings, the visit statistics ledger and the time tracking ledger. Active tracking covers the current session. The ledgers contain saved statistics. Match original IDs, check each metric’s period and count shared URL statistics once.
- **Manual packages and GitHub sync** support the same research workflow. Manual ZIPs can include either or both read-only ledgers. Partial packages filter them by scope. Canvas import ignores them. GitHub sync preserves canvas structure, tags, notes and available timestamps without syncing ledgers. Git history can show changes to a collection. Actual visits require separate usage data. See the [export checks](外部时空上下文导出验收.md) and [manual ledger attachment plan](手动导出包附带只读账本计划.md) in Chinese.
- **Three-Tier Research & LLM Wiki Persistence:**
  1. **Direct Fetch / Non-reasoning:** Direct page retrieval when explicit URLs are given;
  2. **Agentic Search:** Host Agents run multi-step search, cross-section comparison, deduplication, and synthesis;
  3. **Deep Research:** Authorized Deep Research APIs or connectors generate source-cited reports;
  - Persist findings as Markdown / **LLM Wiki** knowledge notes, and import back into the canvas (e.g., R5 AI Special Temporary Section) only after explicit human confirmation.
- **Latency Optimization & Pragmatic SQLite / RAG Trade-offs:**
  - **Tool Performance:** Apply lessons from [codegraph](https://github.com/colbymchenry/codegraph), `smartsearch`, and `aether-search` to flatten deep Python script indirection and eliminate serial tool bottlenecks (e.g., concurrency and payload efficiency around frequent tools like `research_record`).
  - **Native JSON First, No Premature Heavy RAG:** Bookmarks are time-sensitive URL pointers whose target pages constantly change or sit behind logins; maintaining full vector embeddings, rerankers, or GraphRAG incurs high staleness and crawl cost. Query explicit JSON / `.canvas` structure first.
  - **Lightweight Enrichment Candidates:** Evaluate JEV / small-model retrieval scoring and a dedicated retrieval-summary `info` field separate from user-authored `note` (must handle thousands of legacy bookmarks incrementally rather than scraping only on bookmark creation); consider SQLite local indexing only after recurring offline research needs are proven.

---

## 3. AI collaboration through data access and visual interaction

Current priorities are CDP and Browser Use. Authorized hosts can call Canvas APIs through CDP. Assistants such as Browser Use can operate the existing interface when they have access to the extension page. See the [AI collaboration plan (Chinese)](书签画布AI协作计划.md).

- **Step 1 · CDP export and read-only research.** Bookmark-Research starts with existing files or specified Git revisions to browse the directory, read cards and compare versions. For current canvas data or missing usage statistics, users can supply manual exports or authorize scoped CDP reads. Reuse standard and external spatiotemporal context exports. The Skill will document read-only calls that work without source code. Both rule templates will explain manual export paths. Track collection history and browser activity by their respective sources and dates.
- **Step 2 · CDP import.** Follow the [CDP import plan (Chinese)](书签画布CDP定向导入实施计划.md). Reuse or open the target canvas, find free space in the current viewport by default, and add new items without overwriting existing content. Support manual, temporary and dedicated import anchors, automatic pinning of newly imported items and navigation to the results. Run outstanding export checks alongside import tests.
- **Step 3 · Independent editing module.** Revisit scope and design after joint acceptance. Hosts can prepare files using the existing guides in the meantime.
- **Visual interaction.** An external assistant with access to the current window can use the existing interface. Try a title-bar guide to help it find card-specific context menus, collapsed controls and shortcuts. Keep ordinary gestures in the UI.
- **WebMCP (deferred for later evaluation).** Current features and acceptance tests do not depend on WebMCP. When Chrome and Edge extension pages and target hosts support tool discovery and invocation, start with a read-only version check. Then assess whether to expose existing Canvas APIs as tools. See the [experimental WebMCP domain in CDP](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/WebMCP.pdl).
- **Other future work.** Evaluate JEV scoring for search candidates.
- **Extension-Hosted Specialized MCP (Secondary Option):**
  - Exposing the extension's own specialized MCP avoids generic DOM scripting, yet still depends on external browser ports / a local bridge process plus MV3 foreground/background coordination.
- **Cloud Agent APIs + Local Extension Harness (Heaviest Cost, Deferred):**
  - Even when integrating managed cloud Agent runtimes/APIs (such as OpenAI Agents API / Responses API, Cloudflare Agents, AWS Bedrock AgentCore, or direct DeepSeek / Gemini APIs), cloud sandboxes cannot directly touch local `chrome.bookmarks` or canvas DOM—the extension still has to build and maintain a local **Agent harness** (tool bindings, state sync, MV3 background lifetime, key isolation, and human-confirmation UI).
  - That engineering weight is why external package analysis (`Bookmark-Research`) remains the intentional near-term priority compromise.

---

## 4. Explicit Non-Goals

- **No Standalone Desktop Client:** Do not build a separate desktop client or rewrite the canvas into React + XYFlow, SQLite WASM, or an Obsidian plugin.
- **No Persistent Background Scraper or Global History Spying:** Do not turn the extension into a continuous web crawler or replicate `Bookmark-Record-Recommend`'s persistent browsing-stream listener.
- **No Attachment or File Management:** Stay focused on bookmarks, lightweight notes, and canvas topology—not an asset vault or second Obsidian (see [LIMITATIONS_AND_COMPROMISES.md](LIMITATIONS_AND_COMPROMISES.md)).
- **No Silent Write-Back:** AI outputs remain read-only by default; modifying permanent bookmarks or remote sync targets always requires explicit scope selection and user confirmation.

---

## Related Documents

- Platform limits and scope compromises: [LIMITATIONS_AND_COMPROMISES.md](LIMITATIONS_AND_COMPROMISES.md)
- Browser root model & GitHub hash tracking: [FOLLOW_UP_BROWSER_ROOT_MODEL_GITHUB_HASH.md](FOLLOW_UP_BROWSER_ROOT_MODEL_GITHUB_HASH.md)
- Initial user guide: [INITIAL_GUIDE.md](INITIAL_GUIDE.md)
- Versioned historical archive index: [Archived/00--归档索引-请先读.md](Archived/00--%E5%BD%92%E6%A1%A3%E7%B4%A2%E5%BC%95-%E8%AF%B7%E5%85%88%E8%AF%BB.md)
