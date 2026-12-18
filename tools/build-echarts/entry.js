import { init as initChart, use } from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

use([SVGRenderer, BarChart, GridComponent, TooltipComponent]);

// Keep the renderer in sync with the only backend included in the extension.
export function init(element) {
    return initChart(element, null, { renderer: 'svg' });
}

export { connect, disconnect, getInstanceByDom, version } from 'echarts/core';
