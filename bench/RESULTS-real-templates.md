# Real Templates: fastcap vs Takumi

- 日期：2026-12-07T13:55:00.312Z
- 环境：Bun 1.4.5 · darwin/x64 · Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz · 16 核
- 每项：cold 1 + warm 5 + soak 5
- 模板：eve-mission-rust `render-templates/`（0adb4320 / ojita-depth / lp-histogram / lp-histogram-panel / dump-table）
- 当前管线：Vue SSR + unocss + Satori + resvg（chart 走 d3 + resvg）；Takumi：同一 HTML/图表 SVG 直接渲染

## 性能

| 模板 | 引擎 | cold ms | p50 ms | p95 ms | PNG KB | 尺寸 | RSS 峰值Δ MB |
|---|---|---:|---:|---:|---:|---|---:|
| 0adb4320 | current | 558.1 | 40.7 | 50.6 | 9 | 120×162 | +127.3 |
| 0adb4320 | takumi | 232.1 | 11.5 | 16.2 | 7 | 120×169 | +48.3 |
| ojita-depth | current | 2443.5 | 2207.6 | 2222.4 | 154 | 1120×1020 | +51 |
| ojita-depth | takumi | 399.5 | 28.5 | 30.9 | 99 | 1120×1020 | +67.5 |
| lp-histogram | current | 1908.5 | 1485.7 | 1661.2 | 134 | 1280×476 | +39.5 |
| lp-histogram | takumi | 398.9 | 23.2 | 26.4 | 86 | 1280×476 | +68.4 |
| lp-histogram-panel | current | 2005 | 1260.1 | 1474.9 | 86 | 672×323 | +132.2 |
| lp-histogram-panel | takumi | 380.4 | 19.6 | 23.3 | 46 | 672×340 | +86.9 |
| dump-table | current | 798.8 | 369.3 | 427.5 | 229 | 1360×1218 | +277.8 |
| dump-table | takumi | 307.4 | 100.5 | 103.9 | 93 | 1360×1216 | +83.6 |

## 效果（Takumi vs 当前管线）

| 模板 | 当前尺寸 | Takumi 尺寸 | 高度差 | meanAbs | 差异>32 | 暗像素差 | 判定 |
|---|---|---|---:|---:|---:|---:|---|
| 0adb4320 | 120×162 | 120×169 | 4.3% | 9.4 | 10.9% | 0% | ✅ |
| ojita-depth | 1120×1020 | 1120×1020 | 0% | 0.1 | 0.1% | 0% | ✅ |
| lp-histogram | 1280×476 | 1280×476 | 0% | 0.4 | 0.4% | 0% | ✅ |
| lp-histogram-panel | 672×323 | 672×340 | 5.3% | 11 | 11.1% | 0.7% | ✅ |
| dump-table | 1360×1218 | 1360×1216 | 0.2% | 5.3 | 5.6% | 0% | ✅ |

> chart 模板（ojita-depth / lp-histogram）要求尺寸一致、meanAbs≤1、差异>32≤1%；
> Vue 模板允许高度差≤10%、meanAbs≤15、差异>32≤15%（Satori vs Blink 字体度量/行高差异）。
