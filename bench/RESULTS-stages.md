# 性能占比拆解（迁移前 Satori+resvg，v0.2.3）

> v0.3.0 生产已切 Takumi；本页是迁移前旧管线数据，仅用于复盘。

- 环境：Bun / macOS x64 / 16 核
- 每项：3 次预热 + 5 次采样平均；stage 包含其内部 IO/PNG 编码
- 当前管线：Vue SSR + unocss + Satori + resvg；Takumi：同一 HTML/图表 SVG

## 明细（ms）

| 模板 | 引擎 | io | d3 | vue | unocss | parse | chartD3 | chartResvg | satori | finalResvg | prepare | render | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0adb4320 | current | 7 | 1.2 | 0.8 | 1.2 | 1 | 0 | 0 | 15 | 9.8 | 0 | 0 | 35.9 |
| 0adb4320 | takumi | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 3.5 | 8.1 | 11.6 |
| ojita-depth | current | 5.4 | 4.2 | 0 | 0 | 0 | 0 | 2148.5 | 0 | 0 | 0 | 0 | 2158.1 |
| ojita-depth | takumi | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 4.5 | 23.8 | 28.4 |
| lp-histogram | current | 5 | 5.4 | 0 | 0 | 0 | 0 | 1450.5 | 0 | 0 | 0 | 0 | 1460.9 |
| lp-histogram | takumi | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 7.1 | 16.8 | 23.9 |
| lp-histogram-panel | current | 10.7 | 0 | 1.2 | 1 | 3.2 | 8 | 1407.8 | 14.2 | 55.8 | 0 | 0 | 1501.8 |
| lp-histogram-panel | takumi | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 7.1 | 10.8 | 17.9 |
| dump-table | current | 6.5 | 0 | 4.2 | 2.4 | 10.8 | 0 | 0 | 222.1 | 175.3 | 0 | 0 | 421.4 |
| dump-table | takumi | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 15.3 | 109.8 | 125.1 |

## 占比（%）

- **0adb4320 / current**（35.9ms）：satori 41.8% · finalResvg 27.2% · io 19.4% · unocss 3.5% · d3 3.3% · parse 2.7% · vue 2.2%
- **0adb4320 / takumi**（11.6ms）：render 69.5% · prepare 30.5%
- **ojita-depth / current**（2158.1ms）：chartResvg 99.6% · io 0.3% · d3 0.2%
- **ojita-depth / takumi**（28.4ms）：render 84.1% · prepare 15.9%
- **lp-histogram / current**（1460.9ms）：chartResvg 99.3% · d3 0.4% · io 0.3%
- **lp-histogram / takumi**（23.9ms）：render 70.3% · prepare 29.7%
- **lp-histogram-panel / current**（1501.8ms）：chartResvg 93.7% · finalResvg 3.7% · satori 0.9% · io 0.7% · chartD3 0.5% · parse 0.2% · vue 0.1% · unocss 0.1%
- **lp-histogram-panel / takumi**（17.9ms）：render 60.4% · prepare 39.6%
- **dump-table / current**（421.4ms）：satori 52.7% · finalResvg 41.6% · parse 2.6% · io 1.6% · vue 1.0% · unocss 0.6%
- **dump-table / takumi**（125.1ms）：render 87.8% · prepare 12.2%
