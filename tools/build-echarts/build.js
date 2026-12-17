const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { dependencies } = require('./package.json');

const vendor = path.resolve(__dirname, '../../Bookmark-Canvas-main/history_html/vendor');
const notices = [
    'echarts/NOTICE',
    'echarts/LICENSE',
    'echarts/licenses/LICENSE-d3',
    'zrender/LICENSE',
    'tslib/LICENSE.txt'
].map(file => {
    const content = fs.readFileSync(path.join(__dirname, 'node_modules', file), 'utf8');
    return `--- ${file} ---\n${content.replace(/\r\n/g, '\n').trimEnd()}\n`;
});

esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'entry.js')],
    outfile: path.join(vendor, 'echarts.min.js'),
    bundle: true,
    minify: true,
    format: 'esm',
    target: ['chrome100', 'es2020'],
    charset: 'utf8',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    banner: { js: `/*! Apache ECharts ${dependencies.echarts} | Custom SVG bundle for Bookmark Canvas | See echarts.LICENSE */` },
    logLevel: 'info'
});
fs.writeFileSync(path.join(vendor, 'echarts.LICENSE'), notices.join('\n'));
