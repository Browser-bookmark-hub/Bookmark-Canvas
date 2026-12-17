import { init as initChart, use } from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';

use([SVGRenderer, BarChart, LineChart, GridComponent, TooltipComponent, LegendComponent]);

// Keep the renderer in sync with the only backend included in the extension.
export function init(element) {
    return initChart(element, null, { renderer: 'svg' });
}

export { connect, disconnect, getInstanceByDom, version } from 'echarts/core';
