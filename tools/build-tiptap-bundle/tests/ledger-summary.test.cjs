const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

test('ledger overview caches independent revisions, counts distinct saved URLs, and reports read failures', async () => {
    const values = new Map(), fields = new Map();
    let reads = 0, failure = false, meta = { savedAt: 4, manualResetAt: 0 };
    const snapshot = { archiveItems: [['a', 3, 0, '', '']], dayBuckets: [[1, [['a', 1, 0], ['b', 2, 0]]]],
        titleAliases: [['a', [['https://alias.test/page', 'Alias title']]]],
        variants: [['a', ['https://a']]], missingTargets: [], knownTargets: ['a', 'b'], meta: { ...meta } };
    values.set('bcs_ledger_summaries_v1', JSON.stringify({ visit: { version: '4:0', bytes: 999, count: 2, computedAt: 1 } }));
    const ctx = { window: null, performance, setTimeout, document: { addEventListener() {} }, addEventListener() {},
        localStorage: { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v) },
        SearchIndexDb: { getBookmarkVisitMeta: async () => { if (failure) throw Error('db'); return meta; },
            readBookmarkVisitStatsForOverview: async () => { reads++; return snapshot; } } };
    ctx.window = ctx;
    const file = path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html/canvas_info_manage.js');
    const source = fs.readFileSync(file, 'utf8').replace('root.CanvasInfoManage = { open };',
        `root.CanvasInfoManage = { updateLedgerSummaries, setSnapshot(value) { overview = value;
            dialog = { querySelector(selector) { const key = selector.match(/"([^"]+)"/)[1];
                if (!testFields.has(key)) testFields.set(key, { textContent: '' }); return testFields.get(key); } }; } };`);
    ctx.testFields = fields;
    vm.runInNewContext(source, ctx);
    const ui = ctx.CanvasInfoManage;
    const record = { canonicalUrl: 'a', recentDays: { 1: [1, 2, 3, 4] } };
    ui.setSnapshot({ generation: 0, revision: 1, records: [record] });
    await ui.updateLedgerSummaries();
    assert.equal(fields.get('visit-count').textContent, '2');
    assert.equal(reads, 1, 'old combined-size summaries are recalculated');
    const first = JSON.parse(values.get('bcs_ledger_summaries_v1'));
    assert.equal(first.time.bytes, Buffer.byteLength(JSON.stringify(record)));
    assert.equal(first.visit.count, 2);
    assert.equal(first.visit.bytes, [snapshot.archiveItems[0], ...snapshot.dayBuckets[0][1]].reduce((n, row) => n + Buffer.byteLength(JSON.stringify(row)), 0));
    assert.equal(first.visit.auxiliaryBytes, [...snapshot.variants, ...snapshot.titleAliases, ...snapshot.knownTargets].reduce((n, row) => n + Buffer.byteLength(JSON.stringify(row)), 0));
    await ui.updateLedgerSummaries();
    assert.equal(reads, 1, 'unchanged visit ledger does not reload');
    ui.setSnapshot({ generation: 0, revision: 2, records: [] });
    await ui.updateLedgerSummaries();
    const second = JSON.parse(values.get('bcs_ledger_summaries_v1'));
    assert.equal(reads, 1, 'time changes do not reload visit ledger');
    assert.equal(second.time.bytes, 0);
    meta = { savedAt: 5, manualResetAt: 5 };
    Object.assign(snapshot, { archiveItems: [], dayBuckets: [], variants: [], titleAliases: [], knownTargets: ['a', 'b'], meta: { ...meta } });
    await ui.updateLedgerSummaries();
    assert.equal(reads, 2);
    assert.equal(fields.get('visit-count').textContent, '0');
    assert.match(fields.get('visit-size').textContent, /0 B/);
    assert.notEqual(fields.get('visit-auxiliary-size').textContent, fields.get('visit-size').textContent, 'bookmark references remain visible separately after reset');
    assert.equal(JSON.parse(values.get('bcs_ledger_summaries_v1')).time.computedAt, second.time.computedAt);
    failure = true;
    await ui.updateLedgerSummaries();
    assert.match(fields.get('visit-count').textContent, /不可用|Unavailable/);
    assert.match(fields.get('visit-reset').textContent, /不可用|Unavailable/);
});
