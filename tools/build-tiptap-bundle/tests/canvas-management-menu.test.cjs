const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.resolve(__dirname, '../../../Bookmark-Canvas-main/history_html', file), 'utf8');

test('Clipboard opens from Other and follows either Canvas Management entry point', async t => {
  const { window } = new JSDOM(read('history.html'), {
    url: 'https://canvas.test/', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => window.close());
  const get = id => window.document.getElementById(id);
  const nextFrame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
  window.eval(read('bookmark_canvas_module.js') + '\nsetupCanvasManageModal();');
  window.eval(read('canvas_clipboard.js'));
  await nextFrame();

  const group = get('canvasManageOtherSectionText');
  assert.equal(group.textContent, '其他');
  const buttons = group.parentElement.nextElementSibling.querySelectorAll('button');
  assert.deepEqual([...buttons].map(btn => btn.textContent.trim()), ['滚动', '剪贴板', '快捷键']);
  const clipboard = get('canvasClipboardModal');
  for (const [trigger, anchor] of [['canvasManageBtn', 'zoom-indicator'], ['canvasOpenManageBridgeBtn', 'settings']]) {
    get(trigger).click();
    await nextFrame();
    assert.equal(get('canvasManageModal').style.display, 'block');
    buttons[1].querySelector('i').click();
    await nextFrame();
    assert.equal(get('canvasManageModal').style.display, 'none');
    assert.equal(clipboard.style.display, 'block');
    assert.equal(clipboard.dataset.anchoredTo, anchor);
    get('canvasClipboardSettingsBtn').click();
    await nextFrame();
    assert.equal(clipboard.dataset.anchoredTo, anchor);
    window.document.body.click();
    assert.equal(clipboard.style.display, 'none');
  }
});
