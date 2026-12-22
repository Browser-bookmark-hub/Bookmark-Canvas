# Privacy Policy for Bookmark Canvas

**Last Updated:** 2026-12-22

This Privacy Policy explains how Bookmark Canvas (the “Extension”) handles information. The Extension is designed around a local-first principle: **your bookmark and canvas data remain under your control.**

## 1. Information We Handle

The Extension handles the following information only to provide its bookmark-canvas features:

- **Bookmarks and bookmark metadata:** bookmark titles, URLs, folder structure, Tags, and Notes. This information is needed to display, organize, search, import, export, and update bookmarks in the canvas.
- **Browsing history for bookmark analytics (local only):** when bookmark visit statistics, heat/recent search (@热度 / @hot, @最近 / @recent), or folder/bookmark info are used, and during idle warmup shortly after the canvas page or side panel opens, the Extension reads your local browsing history solely for URLs matching your saved bookmarks (including non-generic related pages on the same site whose title exactly matches a unique bookmark; when the corresponding browser history is deleted or the bookmarks change, the local association records are cleared accordingly). Local association records (the original URL and page title of such title-matched pages) are kept as part of the local visit ledger until cleared as described. Browsing history for unrelated non-bookmarked web pages is strictly filtered out and discarded immediately without entering the visit ledger; a small local buffer of browser history-removal signals may be temporarily kept in local storage solely to reconcile deletions and is automatically pruned as snapshots sync.
- **Bookmark activity statistics (local only):** while tracking is enabled, tab activation, window focus, URL changes and browser idle state are used to count wakes and estimate active/composite time for saved bookmark URLs. Permanent and temporary bookmark references are supported. Non-bookmarked page URLs are not added to the tracking ledger. Duplicate URLs share one record. No page content, keystrokes or mouse positions are collected by this tracker.
- **Canvas data and settings:** Permanent Sections, Temporary Sections, Blank Sections, Card Groups, connections, descriptions, layout, local indexes, and related preferences.
- **GitHub configuration and credentials:** if you choose GitHub Push/Pull, the configured repository details and Personal Access Token are handled so the Extension can authenticate directly with GitHub.
- **Favicon-related data:** bookmark URLs may be used to display favicon images; favicon data may be cached locally by the browser or Extension.

The Extension requests the `history` permission solely for the local bookmark analytics described above. It does not request the `cookies`, `webNavigation`, `identity`, `management`, or `scripting` permissions.

## 2. How Your Data Is Handled

**We do not operate a developer backend and do not collect your data on our own servers.**

- **Local processing and storage:** bookmark processing, canvas rendering, search indexing, bookmark visit and activity statistics, settings, and caches are handled locally in your browser. Extension data is stored through browser extension storage and IndexedDB, including `chrome.storage.local` / `unlimitedStorage` where applicable. Browsing history and activity statistics are processed on-device and are not automatically transmitted. Visit and activity ledgers are excluded from canvas backups and GitHub Push/Pull packages.
- **Local exports:** when you export a canvas package, the Extension uses the browser download flow to save it to your device. Manual ZIP exports can include read-only visit and time ledgers. Both options are off by default. Your local selections persist for future full and group exports. Group ledgers cover selected bookmark URLs and may include shared activity, historical URL variants, related titles and bookmark IDs. Review files before sharing. Information-view JSON and CSV snapshots include visit, wake and duration statistics. Search and Records & Tracking exports may also include selected statistics. Search's native bookmark JSON omits these statistics. Imported snapshots do not restore the local statistics ledgers. You control whether to share exported files.
- **Optional GitHub Push/Pull:** when you configure and initiate GitHub Push or Pull, data is sent directly between your browser and the GitHub API for the repository you selected. Your GitHub token is used only for that direct request flow; the project does not proxy it through a developer-operated server.
- **No analytics or sale of data:** the Extension does not include a developer analytics service and does not sell, rent, trade, or share your bookmark or canvas data with third parties.

Data stored in a GitHub repository is subject to GitHub's own privacy policy, security practices, repository visibility settings, and access controls.

## 3. Permissions Justification

The Extension requests the following permissions only for its declared functionality:

- `sidePanel`: display Bookmark Canvas in the browser Side Panel.
- `bookmarks`: read and update bookmarks, folders, and bookmark-tree structure.
- `history`: compute and reconcile local visit frequency and heat statistics exclusively for your saved bookmarks (including local history-deletion reconciliation), during idle warmup after the canvas or side panel opens and when you search or view statistics, entirely within the local browser.
- `storage` and `unlimitedStorage`: persist canvas documents, settings, indexes, and caches locally.
- `clipboardWrite`: copy bookmark URLs, titles, or canvas content to the clipboard when requested by the user.
- `downloads`: export canvas packages to your device.
- `tabs`, `activeTab`, `tabGroups`, and `windows`: support canvas navigation and browser-tab, tab-group, and window-related interactions initiated through the Extension; tab and window state also determine which saved bookmark URL is eligible for local activity tracking.
- `commands`: provide the Extension's keyboard shortcuts.
- `favicon`: display bookmark favicons.
- `idle`: distinguish active, idle and locked periods for bookmark activity estimates; locking stops all time accrual.
- `alarms`: checkpoint eligible foreground bookmark activity every three minutes while the system is active, coalesce bookmark-reference rebuilds, and recover interrupted tracking operations. No high-frequency polling is used.
- `<all_urls>` host permission: allow the Extension's declared URL and favicon-related integration to work across bookmarked sites and allow direct network access for user-configured GitHub Push/Pull. The manifest does not declare a content script that injects into web pages.

## 4. Your Controls and Data Deletion

You control your data:

- In **Settings → Records & Tracking**, you can disable tracking for all saved bookmarks, recalibrate visits, or reset visit statistics from now.
- Visit and activity statistics can be cleared independently without deleting bookmarks or the browser’s original history. Activity cleanup supports today, the last 7 or 30 days, all time, or URLs no longer referenced by any bookmark.
- Activity totals remain until explicitly cleared, including after browser-history deletion or bookmark removal. Up to 95 local-date buckets retain daily detail; older buckets roll into lifetime totals. Disabling tracking stops future accrual and does not erase existing data. Browser crashes may lose uncommitted increments. Statistics cannot reconstruct activity before tracking began.
- You can delete exported files from your device.
- You can remove or revoke the GitHub Personal Access Token you configured, and delete synchronized files or repositories through GitHub.
- You can remove the Extension to remove its local extension data under your browser's normal extension-uninstall behavior.

Before clearing local data or uninstalling, export any canvas packages you want to keep.

## 5. Changes to This Policy

We may update this Privacy Policy when the Extension's data handling or browser-platform requirements change. The latest version will be published in this repository with an updated “Last Updated” date.

## 6. Contact

For questions about this Privacy Policy, please open an issue in the [Bookmark Canvas GitHub repository](https://github.com/Browser-bookmark-hub/Bookmark-Canvas/issues).
