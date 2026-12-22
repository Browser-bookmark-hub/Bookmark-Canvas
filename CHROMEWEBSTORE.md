# Chrome Web Store Listing — Bookmark Canvas

> 更新于 2026-12-22。源码对应 manifest 1.5.0。以下内容为尚未提交到 Chrome Web Store 的草稿。发布版本号、商店后台配置和截图另行确认。

## Store Listing

**Extension Name:** Bookmark Canvas

**Short Description:** Bookmark Canvas: a bookmark manager with sandboxing, JSON Canvas, card-chain splits, and Git sync.

**Detailed Description:**

Organize bookmarks, notes and folders on a visual canvas. Search your bookmarks in grid or table view, and export selected results.

Import snapshots and shared bookmark files as new local copies. Repeated imports remain separate, and imported bookmarks and folders show the date they were added here. Export selected cards as a single ZIP for snapshot import. Only a complete package can replace the entire canvas. Before overwriting, Bookmark Canvas tries to save the current canvas in Backup. If saving fails, you can cancel or continue.

See local bookmark visit counts, wakes and active time in the information view, bookmark or folder details, and search results. Filter each metric by its own date range. Export an information-view tree as a JSON snapshot or CSV table. Open Settings → Records & Tracking to view live tracked tabs and rankings, export snapshots or create temporary cards, and clear visit or time records independently.

Open Usage trends for a bookmark or folder from the grid's Info panel or the Trends column in search results. Choose a preset or enter a custom date range. Save daily trends as a chart image, CSV or JSON. Filenames include the object name and dates. Long names wrap in the trends view and saved images. Bookmark charts show the URL and site icon when available. Folder charts show the number of unique URLs in the folder and its subfolders.

Download visit statistics and tracked time separately or include either read-only ledger in a manual canvas ZIP. Your choices also apply to card groups and selections. CSV headers show reporting periods. JSON statistics include snapshot context before the data. When available, original bookmark IDs link exports to the corresponding bookmarks in a sync package. Search and information-view snapshots identify bookmarks that share a measurement while keeping their individual creation dates. Trends mark unavailable history or tracking data. Review URLs, titles, IDs and daily activity before sharing ledger files.

Activity estimates are stored on this device. They are excluded from canvas backups and GitHub sync. Selected statistics may be included in information-view, trend, search and ranking exports. You can stop tracking at any time. Removing browser history or bookmarks does not automatically erase activity totals.

Support: https://github.com/Browser-bookmark-hub/Bookmark-Canvas/issues

**Category:** Productivity  
**Single Purpose:** Visually organize, search and understand saved bookmarks.  
**Primary Language:** English; Simplified Chinese also supported.

## Graphics & Assets

| Asset | Status | File |
| --- | --- | --- |
| 128×128 store icon | Existing asset; verify with release package | `Bookmark-Canvas-main/icons/icon128.png` |
| Store screenshots | Refresh the information view, custom date controls and bookmark trend export | Show a long name with a sample URL and site icon |
| Promotional tiles | Not prepared in this implementation | — |

## Permissions Justification

| Permission | Type | Purpose |
| --- | --- | --- |
| sidePanel | permissions | Display the canvas in the browser side panel. |
| bookmarks | permissions | Read and organize saved bookmarks and build the eligible tracking URL set. |
| history | permissions | Compute and reconcile on-device visit statistics for saved bookmarks. |
| storage | permissions | Store local settings, canvas documents and resumable session state. |
| unlimitedStorage | permissions | Retain local canvas/index data without the ordinary extension storage quota. |
| clipboardWrite | permissions | Copy selected bookmark or canvas content at the user's request. |
| downloads | permissions | Save user-requested exports locally. |
| tabs | permissions | Open/manage bookmark tabs and identify saved bookmark URLs for local time tracking. |
| tabGroups | permissions | Organize bookmark tabs in browser tab groups. |
| windows | permissions | Support bookmark window operations and determine focus for activity estimates. |
| commands | permissions | Provide existing extension keyboard shortcuts. |
| activeTab | permissions | Support existing user-invoked interactions with the active tab. |
| favicon | permissions | Display bookmark favicons. |
| idle | permissions | Distinguish active, idle and locked periods; lock stops accrual. |
| alarms | permissions | New: low-frequency foreground checkpoints and coalesced reference rebuild/recovery. |
| `<all_urls>` | host_permissions | Existing cross-site bookmark/favicon integration and direct user-configured GitHub requests. No new content script is introduced by time tracking. |

## Privacy & Data Use

No developer-operated data collection service is introduced. Bookmarks, notes, local visit history and bookmark activity are processed for bookmark management. Optional GitHub Push/Pull sends user-selected canvas content and authentication credentials directly to GitHub. The visit/time ledgers are excluded from those packages. Search exports can contain selected statistics and remain under the user's control.

| Data type | Handling |
| --- | --- |
| Web history | Bookmark-only local analytics; no automatic transmission of the ledger |
| User activity | Bookmark wake/duration estimates on-device; no keystroke, mouse-position or page-content capture by this tracker |
| Authentication information | User-configured GitHub token, sent only to GitHub for direct requests |
| User-provided content | Bookmark titles, URLs, notes and canvas content; local by default, optionally exported/synced by the user |
| Other sensitive categories | No new collection added by this feature |

Data is not sold, used for unrelated advertising, or used for creditworthiness/lending. Final store disclosure choices must match the whole release package and the current publisher configuration.

## Privacy Policy

Repository policy: [PRIVACY_POLICY.md](PRIVACY_POLICY.md). The release-package copy is `Bookmark-Canvas-main/PRIVACY_POLICY.md`; both are synchronized. Public store policy URL: retain and verify the existing publisher-configured URL before submission.

## Distribution & Developer Info

Visibility, regions, publisher name and public contact email: retain existing store settings; not inspected or changed by this task. Repository author in manifest: `kk1`.

Support: https://github.com/Browser-bookmark-hub/Bookmark-Canvas/issues  
Homepage: https://github.com/Browser-bookmark-hub/Bookmark-Canvas

## Version History

| Source version | Date | Change | Status |
| --- | --- | --- | --- |
| 1.5.0 working tree | 2026-12-22 | Include optional read-only visit and time ledgers in manual exports. | Draft. Refresh the export dialog screenshot. |
| 1.5.0 working tree | 2026-12-22 | Preserve each saved bookmark’s path and creation time in search, identify shared activity, and distinguish missing data from zero activity in rankings and trends. | Draft. Refresh trend warnings and ledger help screenshots. |
| 1.5.0 working tree | 2026-12-21 | Separate visit and time ledger downloads, label metric periods, include original IDs where available and add daily trend JSON. | Draft |
| 1.5.0 working tree | 2026-12-18 | Open Usage trends from grid and table search results. Keep search exports unchanged. | Draft |
| 1.5.0 working tree | 2026-12-18 | Make custom dates in Usage trends more compact and place Apply and Cancel below the dates on the right. | Draft |
| 1.5.0 working tree | 2026-12-18 | Show site icons and wrap long names in Usage trends and saved charts. Reduce the left margin in the information view and keep rows still when opening charts. Add names, dates and scope to trend images and use matching filenames for daily CSV exports. | Draft |
| 1.5.0 working tree | 2026-12-14 | Simplify partial exports, use short local IDs for new imports and report whether the pre-import backup was saved. | Draft, browser QA pending |
| 1.5.0 working tree | 2026-12-11 | Preserve complete-package restore compatibility and describe overwrite effects without misidentifying newly exported packages as old. Keep protection for partial packages exported by this version. | Draft; 678 automated tests passed, browser QA pending |
| 1.5.0 working tree | 2026-12-10 | Show the specific import error when a single dropped copy file is missing its primary bookmark file | Draft; no store submission |
| 1.5.0 working tree | 2026-12-10 | Keep repeated imports independent, use the new local creation date, resolve permanent-copy snapshot dependencies, and prevent partial packages from replacing the full canvas. Simplified after review; original-date preservation removed. No new permissions. | Draft; automated tests passed, browser QA pending |
| 1.5.0 working tree | 2026-12-08 | Use gray for generated statistics notes in tracking and information-view exports; preserve other existing note colors in information-view snapshots | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Export information-view trees as JSON or CSV snapshots from the Fields controls; place CSV reading guidance before the column headers; simplify tracking exports | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Include all available search detail fields by default in rich JSON and Markdown list exports | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Dismiss canvas settings, backup, and GitHub configuration by clicking outside | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Remember the expanded sections in Records & Tracking across pages | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Fit narrow directory category panels beside the sidebar and dismiss popovers after navigation | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Center visit counts, wake counts, and combined duration in the information view | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Fix lingering drag labels when exiting information view or switching windows during dragging | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Prefer browser favicons, refresh website management icons, and update icons in Records & Tracking | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Restore currently tracked bookmark details when a manually upgraded page is paired with an older background | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Show cleanup reminder dates without times and reduce repeated checks when returning to the canvas | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Refine cleanup reminder actions and reduce inactive reminder work | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Save cleanup reminder settings automatically and streamline the reminder controls | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Restore cleanup reminder settings and dates after manual upgrades | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Configure or disable the cleanup reminder and display its start, last acknowledgement, and next date | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Add a six-month reminder to review unbookmarked tracking records, with direct access to manual cleanup | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Rename Records & Tracking; combine tracking controls and rankings; clarify visit and time cleanup and add state explanation | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Track permanent and temporary bookmarks together without exclusion rules; unify Records & Tracking into collapsible sections; promptly seed history for new bookmark URLs | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Preserve settings and exclusion edits across windows/sidebars, retain tracking when tabs move between windows, reduce repeated ranking refresh work | Draft; no store submission |
| 1.5.0 working tree | 2026-12-08 | Local time/wake tracking, shared information/search views, independent cleanup, alarms permission | Draft; no store submission |

## Review Notes

Time tracking uses the same URL across duplicate bookmarks, keeps daily detail for 95 local dates and rolls older detail into lifetime totals. Same-tab URL changes within the initial 15 seconds remain attributed to the bookmark, including back/forward. Only foreground tracking while the system is active uses the three-minute checkpoint alarm; crashes can lose uncommitted activity. Full physical browser sleep, forced termination and side-panel lifecycle testing remains a release validation item; see the implementation verification record.
