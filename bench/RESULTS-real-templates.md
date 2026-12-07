# Real Templates: fastcap vs Takumi

- 日期：2026-12-07T14:48:55.633Z
- 环境：Bun 1.4.5 · darwin/x64 · Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz · 16 核
- 每项：cold 1 + warm 5 + soak 5
- 模板：eve-mission-rust `render-templates/`（0adb4320 / ojita-depth / lp-histogram / lp-histogram-panel / dump-table）
- 当前管线：fastcap 生产（v0.3.0 起 = Vue SSR + unocss + Takumi）；Takumi：bench 内部独立适配器（同一 HTML/图表 SVG，用于对照模板 API/IO 开销）

## 性能

| 模板 | 引擎 | cold ms | p50 ms | p95 ms | PNG KB | 尺寸 | RSS 峰值Δ MB |
|---|---|---:|---:|---:|---:|---|---:|
| 0adb4320 | current | 488.9 | 11.2 | 19.8 | 7 | 120×169 | +90.5 |
| 0adb4320 | takumi | 283 | 10.8 | 15.9 | 7 | 120×169 | +50.8 |
| ojita-depth | current | 492.4 | 29.1 | 32.1 | 99 | 1120×1020 | +97.3 |
| ojita-depth | takumi | 404.3 | 27.8 | 28.7 | 99 | 1120×1020 | +72.2 |
| lp-histogram | current | 482.4 | 23.8 | 27.8 | 86 | 1280×476 | +101.9 |
| lp-histogram | takumi | 401.2 | 25 | 30.6 | 86 | 1280×476 | +68.7 |
| lp-histogram-panel | current | 574 | 23.7 | 30.9 | 46 | 672×340 | +111 |
| lp-histogram-panel | takumi | 470.7 | 24.1 | 28.9 | 46 | 672×340 | +87.7 |
| dump-table | current | 482.2 | 118.1 | 130.9 | 93 | 1360×1216 | +99.8 |
| dump-table | takumi | 384.7 | 115.9 | 125.1 | 93 | 1360×1216 | +72.4 |

## 效果（Takumi vs 当前管线）

| 模板 | 当前尺寸 | Takumi 尺寸 | 高度差 | meanAbs | 差异>32 | 暗像素差 | 判定 |
|---|---|---|---:|---:|---:|---:|---|
| 0adb4320 | 120×169 | 120×169 | 0% | 0 | 0% | 0% | ✅ |
| ojita-depth | 1120×1020 | 1120×1020 | 0% | 0 | 0% | 0% | ✅ |
| lp-histogram | 1280×476 | 1280×476 | 0% | 0 | 0% | 0% | ✅ |
| lp-histogram-panel | 672×340 | 672×340 | 0% | 0 | 0% | 0% | ✅ |
| dump-table | 1360×1216 | 1360×1216 | 0% | 0 | 0% | 0% | ✅ |

> chart 模板（ojita-depth / lp-histogram）要求尺寸一致、meanAbs≤1、差异>32≤1%；
> 生产与 bench 适配器同用 Takumi 后，预期尺寸/像素完全一致；阈值保留用于捕获模板 API/IO 回归。
