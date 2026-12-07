# Real Templates: fastcap vs Takumi

- 日期：2026-12-07T14:34:03.066Z
- 环境：Bun 1.4.5 · darwin/x64 · Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz · 16 核
- 每项：cold 1 + warm 5 + soak 5
- 模板：eve-mission-rust `render-templates/`（0adb4320 / ojita-depth / lp-histogram / lp-histogram-panel / dump-table）
- 当前管线：fastcap 生产（v0.3.0 起 = Vue SSR + unocss + Takumi）；Takumi：bench 内部独立适配器（同一 HTML/图表 SVG，用于对照模板 API/IO 开销）

## 性能

| 模板 | 引擎 | cold ms | p50 ms | p95 ms | PNG KB | 尺寸 | RSS 峰值Δ MB |
|---|---|---:|---:|---:|---:|---|---:|
| 0adb4320 | current | 456.9 | 17.5 | 20.5 | 7 | 120×169 | +96 |
| 0adb4320 | takumi | 275.6 | 10.5 | 13.6 | 7 | 120×169 | +50.8 |
| ojita-depth | current | 510 | 36.3 | 40.4 | 99 | 1120×1020 | +97.6 |
| ojita-depth | takumi | 397 | 30.2 | 33 | 99 | 1120×1020 | +71.5 |
| lp-histogram | current | 490.2 | 28.9 | 34 | 86 | 1280×476 | +105.3 |
| lp-histogram | takumi | 414.5 | 24.3 | 28.2 | 86 | 1280×476 | +70.3 |
| lp-histogram-panel | current | 645.6 | 53.8 | 55 | 46 | 672×340 | +113 |
| lp-histogram-panel | takumi | 472.7 | 23.8 | 28.1 | 46 | 672×340 | +86.7 |
| dump-table | current | 471.3 | 124.8 | 137.7 | 93 | 1360×1216 | +102.6 |
| dump-table | takumi | 406.7 | 122.7 | 127.2 | 93 | 1360×1216 | +79.5 |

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
