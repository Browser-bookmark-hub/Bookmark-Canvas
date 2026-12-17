# Bookmark Canvas 的 ECharts 构建工具

## 发布扩展

直接压缩 `Bookmark-Canvas-main` 目录内的文件，确保 `manifest.json` 位于 ZIP 根目录。扩展已内置以下两个文件，日常发布无需运行 npm。

- `history_html/vendor/echarts.min.js` 包含柱状图、折线图、直角坐标系、图例、提示卡和 SVG 渲染器。
- `history_html/vendor/echarts.LICENSE` 汇总 ECharts、d3、ZRender 和 tslib 的许可与声明。

## 更新图表库

在本目录执行以下命令。esbuild 会将 `entry.js` 中选用的图表组件及其依赖打包为 `echarts.min.js`。修改入口或升级依赖后，请一并保存源码、锁文件和两份发布文件。

```sh
npm ci
npm run build
```

## 按需加载

在扩展页面打开图表时导入本地 ES 模块。容器应已有可见尺寸。

```js
const charts = await import(chrome.runtime.getURL('history_html/vendor/echarts.min.js'));
const chart = charts.init(container);
chart.setOption({
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: dates },
    yAxis: { type: 'value', minInterval: 1 },
    series: [{ type: 'bar', data: visits }]
});
```

容器尺寸变化时调用 `chart.resize()`，关闭时调用 `chart.dispose()`。同一页面多次导入相同地址会复用模块。

## 离线验证

`npm test` 使用 Playwright 在临时配置目录中启动无头 Edge，离线加载扩展并验证按需加载、SVG 图表、提示卡、缩放与释放。默认使用 macOS 的 Microsoft Edge 和仓库中的扩展目录。可通过 `BCS_BROWSER_EXECUTABLE` 指定支持加载本地扩展的浏览器，通过 `BCS_EXTENSION_DIR` 指向解压后含有 manifest.json 的目录。
