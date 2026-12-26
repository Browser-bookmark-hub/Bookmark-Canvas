# Bookmark-Canvas

[![Linux.do](https://img.shields.io/badge/Linux.do-Portfolio-FFD700?logo=discourse&logoColor=white)](https://linux.do/u/kk1/activity/portfolio) [![GitHub Releases](https://img.shields.io/github/v/release/Browser-bookmark-hub/Bookmark-Canvas?logo=github&logoColor=white&label=GitHub+Releases)](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/releases) [![Chrome Web Store](https://img.shields.io/chrome-web-store/v/phfcempdjanpkhejmlhaokkpnkmbinao?color=0F9D58&logo=googlechrome&logoColor=white&label=Chrome+Web+Store)](https://chromewebstore.google.com/detail/bookmark-canvas/phfcempdjanpkhejmlhaokkpnkmbinao) [![Microsoft Edge Add-ons](https://img.shields.io/badge/Edge_Add--ons-Available-0078D7?logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/aghognidifljbnchpnnfddjccodjaigg) [![GitHub Bookmark-Backup](https://img.shields.io/badge/GitHub-Bookmark--Backup-181717?logo=github&logoColor=white)](https://github.com/Browser-bookmark-hub/Bookmark-Backup) [![GitHub Bookmark-Record-Recommend](https://img.shields.io/badge/GitHub-Bookmark--Record--Recommend-181717?logo=github&logoColor=white)](https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend) [![GitHub Bookmark-Research](https://img.shields.io/badge/GitHub-Bookmark--Research-181717?logo=github&logoColor=white)](https://github.com/Browser-bookmark-hub/Bookmark-Research)

## Switch to [中文文档](docs/README/README.zh.md)...

### Bookmark Research plugin

[Bookmark Research](https://github.com/Browser-bookmark-hub/Bookmark-Research) lets an AI assistant research bookmarks, export a selection from an authorized Canvas tab and organize a local copy in temporary Git history. Research leaves originals intact. On request, import adds the result as new content. It cannot replace an existing card or merge into one.

To move a bookmark between existing sections or drag a card, the host needs an authorized control for that action. UI gestures require a model that can see and operate the page. If the action is unavailable, the assistant should say so up front and offer a copy or manual steps. See [what changes on the canvas](https://github.com/Browser-bookmark-hub/Bookmark-Research#limits).

[Plugin repository and installation guide (Codex, Claude Code, DeepSeek Harness (dsh)) →](https://github.com/Browser-bookmark-hub/Bookmark-Research)

### Rules for AI Agent data editing

If you need rules for AI Agent-assisted editing, or want to understand exported data formats and boundaries:
  - **For a `.canvas` package**, including a full-canvas, card-group, or temporary-selection export, read the bundled `AGENTS.md`.
  - **For a standalone JSON or HTML export**, copy the URL for the template matching the task language below and provide it directly to your agents.

`AGENTS_template_en.md`:

```text
https://raw.githubusercontent.com/Browser-bookmark-hub/Bookmark-Canvas/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template/AGENTS_template_en.md
```

`AGENTS_template_zh.md`:

```text
https://raw.githubusercontent.com/Browser-bookmark-hub/Bookmark-Canvas/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template/AGENTS_template_zh.md
```

### Overview

`Bookmark-Canvas` is a Manifest V3 bookmark manager for Chrome / Edge. It combines browser bookmarks with a visual workspace built on JSON Canvas: browser-backed **Permanent Sections**, independent **Temporary Sections**, **Blank Sections**, **Card Groups**, and directional connections can live together on one canvas.

Use the canvas to keep bookmark trees spatially organized without turning it into a second file manager. Canvas packages (sample data packages are available from selected [Releases](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/releases/download/v1.0.0/bookmark-canvas-selection-20260730-122655_example.zip)) can be imported and exported locally, or **Push**ed to and **Pull**ed from a GitHub repository. The exported package includes [AGENTS_template](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/tree/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template) so compatible AI clients can understand the data boundary before working with it.

### Preview

#### Video Preview

[![Watch the Bookmark Canvas demo](https://img.youtube.com/vi/aOxFcbBQD98/maxresdefault.jpg)](https://www.youtube.com/watch?v=aOxFcbBQD98)

#### Screenshot Preview

<p align="center"><strong>Side Panel (Card Fullscreen) and Tab (Global State)</strong></p>

![Side Panel (card fullscreen) and tab (global state)](Media%20and%20icons/v1.0.0/%E7%94%BB%E5%B8%83%E7%A4%BA%E4%BE%8B%E5%9B%BE%20en.png)

<p align="center"><strong>GitHub Configuration</strong></p>

![GitHub configuration](Media%20and%20icons/v1.0.0/GitHub%E9%85%8D%E7%BD%AE%20en.png)

#### Bookmark Ecosystem

<table>
  <tr>
    <th width="33.33%"><a href="https://github.com/Browser-bookmark-hub/Bookmark-Canvas">Bookmark-Canvas</a></th>
    <th width="33.33%"><a href="https://github.com/Browser-bookmark-hub/Bookmark-Backup">Bookmark-Backup</a></th>
    <th width="33.33%"><a href="https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend">Bookmark-Record-Recommend</a></th>
  </tr>
  <tr>
    <td><img width="100%" alt="Bookmark Canvas Codex-processed workspace example" src="Media%20and%20icons/v1.0.0/生态--书签画布--经过codex处理%20zh%20en.png"></td>
    <td><img width="100%" alt="Bookmark Backup export example" src="Media%20and%20icons/v1.0.0/生态--书签备份--画布示例--当前变化%20zh%20en.png"></td>
    <td><img width="100%" alt="Bookmark Record and Recommend related-history example" src="Media%20and%20icons/v1.0.0/生态--书签记录与推荐--画布示例--关联记录zh%20en.png"></td>
  </tr>
</table>

### Initial Guide

When an empty canvas first opens, three guide cards are visible: **Canvas Basics**, **Quick Actions**, and **Features**. The complete three-part [Initial Guide](docs/INITIAL_GUIDE.md) covers Canvas Basics, Quick Actions, and Features, and we recommend becoming familiar with these six rules first:

1. **Basic interaction:** Permanent Sections directly represent the browser bookmark tree. <ins>Drag a bookmark or folder from a Permanent Section or Temporary Section onto a blank canvas area to create a new Temporary Section</ins>. Permanent Sections use an object-copy rule; Temporary Sections use move semantics in both directions. <ins>Bookmarks and folders can also be dragged between sections</ins>.
2. **Side Panel and HTML Page:** click the extension icon to open the Side Panel, where <ins>card fullscreen is especially useful</ins>. Click **HTML Page** to open or locate the Bookmark Canvas tab, or use:
   - `Ctrl + Shift + X` (`Command + Shift + X` on macOS): open the Side Panel through the extension action.
   - `Ctrl + Shift + Space` (`Command + Shift + Space` on macOS): open or locate the Bookmark Canvas tab.
3. **Zoom and pan:**
   - **`Ctrl + Scroll`:** zoom the canvas.
   - **`Space + Left Click`:** pan the canvas.
   - **Trackpad pinch / two-finger scroll:** zoom / pan respectively.
   - **`Shift + Scroll`:** move horizontally and bypass section-level vertical-scroll capture.
4. **Batch / selection operations (Batch Mode):**
   - **`Option / Alt + Left click`:** enter batch mode and select this item.
   - **`Left click`:** toggle individual items in batch mode.
   - **`Shift + Left click`:** select a range from the last item clicked.
   - **`Option / Alt + A`:** select all bookmark and folder items in the card under the cursor.
   - **`Option / Alt + X`:** cut selected bookmarks and folders.
   - **`Option / Alt + C`:** copy selected bookmarks and folders.
   - **`Option / Alt + V`:** paste at the cursor: inside a folder, below a bookmark at the same level, at a Temporary Section root, at the Bookmarks Bar root for a blank Permanent Section, or in a new `Paste` Temporary Section on blank canvas.
   - **Text:** keep native browser paste behavior.
5. **Mouse rules:**
   - **`Ctrl + Left Click`:** pan the canvas or move a card.
   - **`Ctrl + Right Click`:** resize a card; use `Ctrl + Right Click` again to finish.
   - **Left-drag on a blank area:** select elements into a temporary selection group.
   - **Ordinary right-click:** open the current object's menu (Permanent Section, Permanent Section Copy, Temporary Section, Special Temporary Section, Blank Section, Card Group, connection line, temporary selection group, or blank canvas area) for fullscreen, locate, pin, color, rename, delete, or <ins>export</ins>.
6. **Push / Pull safety:** Push cleans the configured remote sync directory. ⚠️ <ins>Do **not** keep unrelated notes or media there: they can be permanently deleted. External file nodes such as video, audio, image, and PDF nodes are not supported</ins>. See [Limitations and Compromises](docs/LIMITATIONS_AND_COMPROMISES.md).

### Roadmap

#### Near-term

- [x] **AI agent rules & companion plugin (`AGENTS_template` + `Bookmark Research`)**: Exported and pushed packages bundle [AGENTS_template](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/tree/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template) to define schemas and editing boundaries. The companion plugin [Bookmark Research](https://github.com/Browser-bookmark-hub/Bookmark-Research) (Skill + local MCP + CLI for Codex, Claude Code, DeepSeek Harness) is released. Supports [R5](#ref-r5) ecosystem co-building with [Bookmark Backup](https://github.com/Browser-bookmark-hub/Bookmark-Backup) and [Bookmark Record and Recommend](https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend).
- [x] **Search table view, visit analytics & rich text (`v1.5.0`)**: Added the multi-dimensional Tabulator table view in Search, daily-bucketed local visit statistics (`@hot` / `@recent`), TipTap v3 rich text editing, and offline Mermaid rendering with lightbox preview.
- [ ] **Ecosystem & Agent Plugin integration**: Continue packaging Skills and MCP tools around the [Agent Plugin specification](https://agent-plugins.org/specification) (reference: [Claude Code plugin docs](https://code.claude.com/docs/en/plugins)). See [`docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md`](docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md).

#### Long-term

- [x] 🔄 **Settings separation & companion context export (Partially Implemented / 半✅)**: One-click copying of anchor viewports (`visibleRange`, `type: "bookmark-canvas-anchor"`) is implemented. Planned next: standalone `setting.json` persistence and an optional read-only runtime context export (visit counts, anchor viewports, pin/collapse state) for [Bookmark Research](https://github.com/Browser-bookmark-hub/Bookmark-Research) while keeping core `.canvas`/`.json` packages clean.
- [x] 🔄 **Performance & memory architecture (Ongoing / 阶段性进展)**: Shipped directory tree lazy-loading, forced-reflow removal, low-detail degradation, and viewport DOM virtualization; next directions include shell-vs-payload memory separation (on-demand `bcs:section` loading) and low-detail zoom hysteresis. See [`docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md`](docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md).
- [ ] **Storage protocol & creation-time provenance evolution**: The temporary-section schema upgrade keeps a validated reference implementation shelved on the experimental branch (main branch unchanged per Compromise 8); creation-time provenance for canvas elements (blank cards, card groups, edges) prefers a non-invasive external ledger over in-format fields, subject to import/export fidelity review. See [`docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md`](docs/ROADMAP_AND_ARCHITECTURE_OUTLOOK.md).
- [ ] **More languages and UI QA**: Expand copy coverage and layout QA beyond Simplified Chinese and English (README translations under [`docs/README/`](docs/README/)). See [`docs/LIMITATIONS_AND_COMPROMISES.md`](docs/LIMITATIONS_AND_COMPROMISES.md).
- [ ] **Limits, compromises, and external-change tracking**: Maintain scope boundaries (no attachment manager, file manager, or second Obsidian) and track Chrome / Edge bookmarks APIs, GitHub hash rules, and browser-automation boundaries. See [`docs/LIMITATIONS_AND_COMPROMISES.md`](docs/LIMITATIONS_AND_COMPROMISES.md) and [`docs/FOLLOW_UP_BROWSER_ROOT_MODEL_GITHUB_HASH.md`](docs/FOLLOW_UP_BROWSER_ROOT_MODEL_GITHUB_HASH.md).

### Docs

- [Documentation](docs/)
- [Archive index](docs/Archived/00--%E5%BD%92%E6%A1%A3%E7%B4%A2%E5%BC%95-%E8%AF%B7%E5%85%88%E8%AF%BB.md)

### References

**External projects**

- [JSON Canvas](https://github.com/obsidianmd/jsoncanvas)
- [Obsidian JSON Canvas Skill](https://github.com/kepano/obsidian-skills/tree/main/skills/json-canvas)
- [xyflow](https://github.com/xyflow/xyflow)
- [Obsidian Editing Toolbar](https://github.com/PKM-er/obsidian-editing-toolbar)
- [AltSnap](https://github.com/RamonUnch/AltSnap)

**Third-party components bundled with the extension**

| Upstream project | Purpose | Build |
| --- | --- | --- |
| [Tiptap](https://github.com/ueberdosis/tiptap) | Rich text editing with custom canvas extensions | [`build-tiptap-bundle`](tools/build-tiptap-bundle/) |
| [Pele](https://github.com/obsidianmd/pele) | Offline rendering of Mermaid diagrams | [`build-pele`](tools/build-pele/) |
| [Apache ECharts](https://github.com/apache/echarts) | Daily visits, wakes and time charts in bookmark info | [`build-echarts`](tools/build-echarts/) |
| [Tabulator](https://github.com/tabulator-tables/tabulator) | Search results in table view | Vendored |
| [Marked](https://github.com/markedjs/marked) | Markdown parsing | Vendored |
| [idb](https://github.com/jakearchibald/idb) | IndexedDB access for search and time tracking | Vendored |
| [Font Awesome Free](https://github.com/FortAwesome/Font-Awesome) | Interface icons | Vendored |

## Format

The following R2-R7 format examples are mirrored from [AGENTS_template](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/tree/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template). Sample data packages are available from selected [Releases](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/releases).

<ins>If an Agent reads this section, it must read both linked materials above and must not skip AGENTS_template.</ins>

### R2. Permanent Main JSON Example
Use this shape only when the user explicitly asks to edit the permanent browser-bookmark tree.
The `identityMap` metadata entry below points to the bookmark node with the same `syncId` in `tree`; `tags` may contain multiple entries, while `note` is a single note and `noteColor` is its sibling field.
```json
{
  "format": "bookmark-canvas-section",
  "schemaVersion": 3,
  "sectionType": "permanent",
  "slot": "A",
  "title": "Permanent Bookmarks",
  "descriptionMd": "Describe what this permanent bookmark tree contains.",
  "fileRole": "primary",
  "fileNote": "Primary permanent file: canonical bookmark tree source.",
  "identityMap": [
    {
      "syncId": "syncId_20260530_hash_2i6f661",
      "note": "Check whether this promo-code search is still useful before keeping it.",
      "noteColor": "orange",
      "tags": [
        {
          "color": "green",
          "text": "coupon"
        },
        {
          "color": "purple",
          "text": "promo"
        }
      ]
    }
  ],
  "tree": {
    "title": "",
    "id": "syncId_20260530_hash_4xl2x2i",
    "children": [
      {
        "title": "Bookmarks Bar",
        "id": "syncId_20260530_hash_1c4v645",
        "parentId": "syncId_20260530_hash_4xl2x2i",
        "folderType": "bookmarks-bar",
        "syncing": false,
        "children": [
          {
            "title": "windsurf promo code - Google Search",
            "id": "syncId_20260530_hash_2i6f661",
            "parentId": "syncId_20260530_hash_1c4v645",
            "url": "https://www.google.com/search?q=windsurf+promo+code"
          }
        ]
      },
      {
        "title": "Other Bookmarks",
        "id": "syncId_20260530_hash_8r5t1v6",
        "parentId": "syncId_20260530_hash_4xl2x2i",
        "folderType": "other",
        "syncing": false,
        "children": []
      }
    ]
  }
}
```

<a id="ref-r3"></a>
### R3. Permanent Copy Anchor Example
A permanent copy is a view anchor, not another bookmark tree.
```json
{
  "format": "bookmark-canvas-section",
  "schemaVersion": 2,
  "sectionType": "permanent",
  "slot": "B",
  "title": "Permanent Bookmarks",
  "fileRole": "copy-anchor",
  "anchorOnly": true,
  "fileNote": "Permanent copy anchor file: tree content is inherited from primary file; this file keeps per-copy description and canvas anchor.",
  "inheritFrom": "<vault-relative path to slot A json>",
  "copyId": "permanent-copy-1780113045642-gtjhd",
  "descriptionMd": "Copy-specific notes."
}
```

<a id="ref-r4"></a>
### R4. Regular Temporary Section Examples

Top-level regular chain section:
The child bookmark below shows `tags` and `note`/`noteColor` as sibling metadata on the same temporary item; omit these fields when an item has no metadata.
For temporary items, the explicit `type` distinguishes folders from bookmarks; do not infer the item kind from placeholder fields such as an empty `url` or `children` array.
```json
{
  "format": "bookmark-canvas-section",
  "schemaVersion": 2,
  "sectionType": "temporary",
  "id": "temp-section-A-1",
  "label": "A-1",
  "title": "Research set",
  "tempKind": "regular",
  "source": "",
  "descriptionMd": "A sandbox bookmark tree. This does not directly edit browser bookmarks.",
  "items": [
    {
      "id": "tempId_20260530_hash_6u3p4w4",
      "sectionId": "temp-section-A-1",
      "title": "AI",
      "url": "",
      "type": "folder",
      "children": [
        {
          "id": "tempId_20260530_hash_1z42o1g",
          "sectionId": "temp-section-A-1",
          "title": "GitHub Trending · JavaScript",
          "url": "https://github.com/trending/javascript?since=daily",
          "type": "bookmark",
          "note": "Daily JavaScript trending page; useful for discovery.",
          "noteColor": "blue",
          "tags": [
            {
              "color": "orange",
              "text": "trends"
            },
            {
              "color": "blue",
              "text": "JavaScript"
            }
          ],
          "children": []
        }
      ]
    }
  ]
}
```
Derived chain section:
```json
{
  "format": "bookmark-canvas-section",
  "schemaVersion": 2,
  "sectionType": "temporary",
  "id": "temp-section-A-1-1",
  "label": "A-1-1",
  "title": "Research set - refined",
  "tempKind": "regular",
  "source": "",
  "descriptionMd": "Derived from A-1; keep only the refined subset.",
  "items": []
}
```

<a id="ref-r5"></a>
### R5. AI Special Temporary Section Example
Use this when AI adds suggested bookmarks or a generated bookmark tree and no existing target was specified. If the user or context names an existing target, follow [S2](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/blob/main/Bookmark-Canvas-main/history_html/transfer_AI_sync/AGENTS_template/AGENTS_template_en.md#s2-ai-generated-bookmark-routing).

R5 is also an ecosystem co-building reference: other plugins or tools can use this structure when contributing generated, recommended, or processed results to Bookmark Canvas. See [Bookmark-Backup](https://github.com/Browser-bookmark-hub/Bookmark-Backup) and [Bookmark-Record-Recommend](https://github.com/Browser-bookmark-hub/Bookmark-Record-Recommend) for related ecosystem directions.

```json
{
  "format": "bookmark-canvas-section",
  "schemaVersion": 2,
  "sectionType": "temporary",
  "id": "temp-section-AI",
  "label": "AI",
  "title": "AI title here",
  "tempKind": "special",
  "source": "ai-generated",
  "descriptionMd": "Describe the generated bookmark tree and why these links were grouped.",
  "items": [
    {
      "id": "tempId_20260530_hash_x6k2d5e",
      "sectionId": "temp-section-AI",
      "title": "Generated links",
      "url": "",
      "type": "folder",
      "children": [
        {
          "id": "tempId_20260530_hash_8a4c1d2",
          "sectionId": "temp-section-AI",
          "title": "Example generated bookmark",
          "url": "https://example.com/",
          "type": "bookmark",
          "note": "Explain why this generated link is useful.",
          "noteColor": "blue",
          "tags": [
            {
              "color": "purple",
              "text": "AI"
            }
          ],
          "children": []
        }
      ]
    }
  ]
}
```

<a id="ref-r6"></a>
### R6. .canvas Example
Paths in file nodes are vault-relative, not relative to the `.canvas` file; `inheritFrom` in permanent copy anchors uses the same vault-relative path convention. When file references are added, deleted, moved, renamed, or edited, match the prefix style already used in the current `.canvas` and update every affected `file` / `inheritFrom` reference; follow Obsidian JSON Canvas path handling.
Complete canvas data package root directories can have three prefix styles: existing vault root uses `<canvas-data-package-root-name>/Permanent/...`; existing vault subfolder uses `<vault-subdir>/<canvas-data-package-root-name>/Permanent/...`; using the canvas data package root directory itself as a standalone vault uses `Permanent/...` with no canvas-data-package-root-name prefix.
In the example below, `<prefix>` means empty, `<canvas-data-package-root-name>/`, or `<vault-subdir>/<canvas-data-package-root-name>/`.
For a default single-arrow edge from `fromNode` to `toNode`, omit `fromEnd` and `toEnd`; add `toEnd: "none"` only for no-arrow edges, and `fromEnd: "arrow"` for two-ended arrows.
This is only a structural example. In real edits, do not treat `.canvas` as a text template; parse it as JSON, modify the object, and serialize it back so quotes, backslashes, and multilingual text cannot corrupt the JSON.
```json
{
  "nodes": [
    { "id": "permanent-section", "type": "file", "file": "<prefix>Permanent/A-PermanentBookmarks.json", "x": 0, "y": 0, "width": 600, "height": 600, "color": "4" },
    { "id": "permanent-section-copy-permanent-copy-1780113045642-gtjhd", "type": "file", "file": "<prefix>{{PERMANENT_MD_REL_2}}", "x": 720, "y": 0, "width": 600, "height": 600, "color": "4" },
    { "id": "card-group-ai", "type": "group", "x": -40, "y": 700, "width": 1320, "height": 620, "label": "AI workspace", "color": "5" },
    { "id": "temp-section-AI", "type": "file", "file": "<prefix>Temporary/Special temporary/AI title.json", "x": 0, "y": 760, "width": 525, "height": 380, "color": "#e9973f" },
    { "id": "md-node-ai-prompt", "type": "text", "text": "Prompt or notes for this generated bookmark set.", "x": 600, "y": 760, "width": 420, "height": 260, "color": "#888888" }
  ],
  "edges": [
    { "id": "edge-ai-1", "fromNode": "md-node-ai-prompt", "fromSide": "right", "toNode": "temp-section-AI", "toSide": "left", "color": "#999999", "label": "generated set" }
  ]
}
```

<a id="ref-r7"></a>
### R7. Tag Palette and Note Metadata
```json
{
  "note": "Plain-text bookmark/folder note.",
  "noteColor": "orange",
  "tags": [
    {
      "color": "blue",
      "text": "design reference"
    }
  ]
}
```
- In the example above, `tags[].color` and `noteColor` are lowercase English palette names only: `red`, `orange`, `yellow`, `green`, `blue`, `purple`, `gray`.
- The exported color value must be the lowercase English name only; do not write hex values (such as `#0a84ff`), `colorHex`, Obsidian canvas color numbers, or CSS variable names.
- Permanent `identityMap` entries add `syncId` to the same shape; temporary items inline these fields directly.
- `noteColor` is a sibling field of `note` and `tags`, not part of a tag object; do not write it as `{ "color": "...", "text": "..." }`.

## Data & Privacy

- Canvas data, settings, local indexes, and caches are stored in the browser extension's local storage / IndexedDB by default; this project does not operate a dedicated backend service.
- GitHub Push / Pull is optional and only accesses the repository configured by the user.
- Permissions include bookmarks, storage, downloads, tabs, tab groups, windows, active-tab access, favicon access, idle state, and host access; they support bookmark management, canvas interaction, favicon display, and related browser integration.
- See the [Privacy Policy](PRIVACY_POLICY.md) for the complete data-handling and permission explanation.

## License
[GPL-3.0](Bookmark-Canvas-main/LICENSE).

## [Back to top](#switch-to-中文文档)
