# fastcap render benchmark

比较同一套输入（HTML / 图表 SVG / 字体）下，不同渲染路径的 **耗时、内存、输出体积与视觉一致性**。

> 关联方案：[09-font-loading.md](../docs/09-font-loading.md)（字体子集化）、[08-memory-management.md](../docs/08-memory-management.md)（内存池化）、[07-performance-research.md](../docs/07-performance-research.md)（技术栈调研）。

## 快速开始

```bash
cd bench

# 如尚未安装根依赖（bench 复用 src/ 的 HTML 转换，需要根 node_modules）
cd .. && bun install --frozen-lockfile && cd bench

# 安装 benchmark 依赖（独立于根目录依赖；不进入 production 镜像）
bun install

# 生成图表夹具（仅首次/修改 examples 后需要）
bun make-fixtures.ts

# 全量：card + chart + large
bun run.ts

# 快速：每项 8 次 warm + 8 次 soak
bun run.ts --quick

# 只跑 chart，指定次数
bun run.ts --scenarios=chart --iterations=20 --soak=20

# 小图场景（独立结果文件，不覆盖上方全量结果）
bun run.ts --scenarios=icon,tiny,small --iterations=30 --soak=15 --fresh --out=-small
```

产物：

- `RESULTS.md` / `RESULTS.json`：本次结果（会覆盖）。
- `RESULTS-small.md` / `RESULTS-small.json`：小图场景结果（`--out=-small`）。
- `out/`：`compare.ts` 生成的可视化对比 PNG（已 gitignore）。
- `.bench-cache/`：字体子集缓存/临时包目录（已 gitignore）。

## 场景

| 场景 | 尺寸 | 内容 |
|---|---|---|
| `icon` | 64×64 | 单字图标；测试固定开销下限 |
| `tiny` | 200×120 | 两行文字的小图 |
| `small` | 480×270 | 标题 + 6 行的小卡片 |
| `card` | 800×600 | 12 行中文卡片，无图表；比较布局/文本/最终 PNG |
| `chart` | 1200×630 | 仓库 `examples/bar-chart` 真实模板，18 个中文轴标签，1 个图表 |
| `large` | 1600×1200 | 大画布 + 一个 1200×600 图表；放大内存/像素成本 |

## 引擎

| 引擎 | 说明 |
|---|---|
| `current` | 仓库真实管线：satori 0.29 + resvg + d3 + 临时包目录（仅 `chart`） |
| `satori029-resvg` | satori 0.29 + resvg（图表 resvg 光栅化，最终 resvg） |
| `satori064-resvg` | satori 0.64.3 + resvg |
| `satori064-sharp` | satori 0.64.3 + sharp 最终 PNG（图表仍 resvg） |
| `satori064-subset-resvg` | satori 0.64.3 + **图表字体子集** + resvg |
| `satori064-subset-sharp` | satori 0.64.3 + **图表字体子集** + sharp |
| `takumi` | [Takumi](https://github.com/kane50613/takumi) 直接渲染 HTML；图表 SVG 以 `<img>` 内嵌，无 satori/resvg |

> `current` 包含 d3 执行与临时目录；其余引擎使用同一份 HTML + `fixtures/bar-chart.svg`，只比较渲染路径。`takumi` 的 9–15ms 不含 d3 生成 SVG（固定模块路径下 d3 约 2ms）。

## 测量方法

- 每个 `(scenario, engine)` 在**独立子进程**中运行，避免字体/原生库缓存互相污染。
- **cold**：进程内首次渲染（含引擎初始化、字体解析、子集化）。
- **warm**：固定输入重复 `N` 次，取 p50 / p95。
- **RSS**：cold + warm + soak 期间采样 `process.memoryUsage().rss` 的峰值；随后 `Bun.gc(true)` 记录 GC 后值。
  - 不提前 GC（提前 GC 会隐藏峰值）；resvg 的像素缓冲不会因 GC 完全释放。
- 输出尺寸与 PNG 字节由产物直接解析。

## 最近一次结果

环境：Bun 1.4.5 · darwin/x64 · Intel i9-9980HK（16 核）· 2026-12-07  
每项：cold 1 次 + warm 10 次 + soak 10 次；`--fresh` 清空子集缓存，使 cold 包含首次子集化成本。

### card

| 引擎 | cold ms | p50 ms | p95 ms | PNG KB | RSS 峰值Δ MB | GC 后Δ MB |
|---|---:|---:|---:|---:|---:|---:|
| satori029-resvg | 374.6 | 54.4 | 66.0 | 39 | +247.4 | +129.4 |
| satori064-resvg | 423.7 | 54.4 | 69.1 | 39 | +240.5 | +149.7 |
| satori064-sharp | 448.4 | 54.1 | 72.2 | 39 | +174.7 | +114.0 |
| **takumi** | 228.7 | **14.7** | **26.3** | 9 | **+47.1** | **+34.6** |

### chart

| 引擎 | cold ms | p50 ms | p95 ms | PNG KB | RSS 峰值Δ MB | GC 后Δ MB | 子集 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| current | 1001.1 | 480.9 | 545.9 | 40 | +138.2 | +136.1 | - |
| satori029-resvg | 751.7 | 461.9 | 469.1 | 40 | +360.5 | +304.5 | - |
| satori064-resvg | 812.4 | 458.4 | 468.1 | 40 | +344.5 | +320.4 | - |
| satori064-sharp | 822.9 | 432.4 | 450.7 | 44 | +221.4 | +198.9 | - |
| satori064-subset-resvg | 674.0 | 226.1 | 237.7 | 40 | +397.0 | +342.9 | 101.9 |
| satori064-subset-sharp | 676.9 | **188.2** | **216.1** | 44 | +223.2 | +215.3 | 107.9 |
| **takumi** | 168.5 | **14.1** | **19.2** | 13 | **+47.7** | **+28.2** | - |

### large

| 引擎 | cold ms | p50 ms | p95 ms | PNG KB | RSS 峰值Δ MB | GC 后Δ MB |
|---|---:|---:|---:|---:|---:|---:|
| satori029-resvg | 886.2 | 567.2 | 601.0 | 55 | +476.4 | +423.3 |
| satori064-resvg | 926.6 | 562.1 | 578.2 | 54 | +469.5 | +439.0 |
| satori064-sharp | 924.6 | 533.5 | 603.8 | 75 | +194.8 | +190.6 |
| **takumi** | 198.0 | **25.4** | **32.7** | 14 | **+44.1** | **+31.1** |

### 小图（n=30，独立运行 `--out=-small`）

| 场景 | 尺寸 | satori029-resvg | satori064-resvg | satori064-sharp | **takumi** | Takumi 加速 |
|---|---:|---:|---:|---:|---:|---:|
| `icon` | 64×64 | 3.0ms | 2.7ms | 6.0ms | **2.2ms** | 1.4x |
| `tiny` | 200×120 | 5.6ms | 6.6ms | 9.5ms | **2.7ms** | 2.1x |
| `small` | 480×270 | 18.9ms | 19.9ms | 25.1ms | **7.2ms** | 2.6x |
| `card`（参考） | 800×600 | 54.4ms | 54.4ms | 54.1ms | **14.7ms** | 3.7x |

> 小图仍然更快，但**固定开销占比上升**：64×64 只快 1.4x，200×120 约 2.1x，480×270 约 2.6x；画布/内容越大，Takumi 的相对优势越明显（chart 场景 34x）。
> `sharp` 在 64×64/200×120 反而比 satori+resvg 慢（native 调用开销），**不适合替代小图的最终 PNG**。
> 冷启动 Takumi 约 154–169ms，仍低于 satori 路径的 275–326ms。
> 小图的内存仍有固定 native 开销：46 次渲染峰值 satori +86~219MB vs Takumi +43~53MB（`RESULTS-small.md`）。

> RSS 是“cold+warm+soak”累计峰值，用于横向比较；单次泄漏量随画布面积/图表数变化。受采样与分配器影响，`current` 的数值会低于等价 render-only 组合，但趋势一致：resvg 路径增长到数百 MB，Takumi 稳定在几十 MB。

## 真实模板（eve-mission-rust 5 个）

用 `test/fixtures/real-templates/` 里从 eve-mission-rust 复制的 5 个线上模板，跑当前管线 vs Takumi：

```bash
cd bench
bun real-templates.ts --iterations=5 --soak=5
```

该脚本同时是**效果测试**：对每个模板比较尺寸、meanAbs、差异 >32 的像素、暗像素差；不满足阈值会以非 0 退出。

对比图（左 current / 右 Takumi）：

```bash
bun make-compare-images.ts
```

输出 `out-real/compare-<id>.png` 与 `out-real/compare-all.png`（已 gitignore，按需生成）。

| 模板 | 生产 p50（v0.3.0 Takumi） | bench 适配器 p50 | 生产尺寸 | 适配器尺寸 | meanAbs | 判定 |
|---|---:|---:|---|---|---:|---|
| `0adb4320`（/m 任务列表） | 17.5ms | 10.5ms | 120×169 | 120×169 | 0 | ✅ |
| `ojita-depth`（盘口深度图） | 36.3ms | 30.2ms | 1120×1020 | 1120×1020 | 0 | ✅ |
| `lp-histogram`（直方图） | 28.9ms | 24.3ms | 1280×476 | 1280×476 | 0 | ✅ |
| `lp-histogram-panel`（面板 + Chart） | 53.8ms | 23.8ms | 672×340 | 672×340 | 0 | ✅ |
| `dump-table`（1360 宽表） | 124.8ms | 122.7ms | 1360×1216 | 1360×1216 | 0 | ✅ |

- **v0.3.0 起生产默认就是 Takumi**；上表“生产”走完整模板 API/包落盘/字体加载，“bench 适配器”只做 HTML/SVG 准备，差异是 API/IO 开销。
- 迁移前（Satori + resvg）的历史对比见 v0.2.3 的 `RESULTS-real-templates.md` / `docs/07-performance-research.md`：chart 1.3–2.2s vs Takumi 20–30ms。
- 生产与适配器现在**尺寸/像素完全一致**（meanAbs 0）；Vue 模板相对 Satori 的高度差 0.2–5.3% 已固化进 golden 基线。
- chart 的生产 p50 已降到 **17–54ms**；`dump-table` 仍 ~125ms，主要是 36 行宽表的布局/渲染。生产比 bench 适配器多 6–30ms，是模板 API/包落盘/字体加载开销，可继续用内容寻址包目录优化。

详细数据：[RESULTS-real-templates.md](./RESULTS-real-templates.md) / [RESULTS-real-templates.json](./RESULTS-real-templates.json)。

### 性能占比拆解（迁移前 Satori+resvg）

> 这是 v0.2.3 迁移前的 stage 拆解；v0.3.0 生产已是 Takumi，下面的占比仅用于理解旧管线成本。

```bash
bun profile-stages.ts
```

输出 [RESULTS-stages.md](./RESULTS-stages.md) / [RESULTS-stages.json](./RESULTS-stages.json)。要点：

| 模板 | 当前管线主要耗时 | Takumi 主要耗时 |
|---|---|---|
| `0adb4320` | Satori 41.8% + 最终 resvg 27.2% + IO 19.4% | render 69.5% / prepare 30.5% |
| `ojita-depth` | 图表 resvg **99.6%** | render 84.1% / prepare 15.9% |
| `lp-histogram` | 图表 resvg **99.3%** | render 70.3% / prepare 29.7% |
| `lp-histogram-panel` | 图表 resvg **93.7%** + 最终 resvg 3.7% + Satori 0.9% | render 60.4% / prepare 39.6% |
| `dump-table` | Satori **52.7%** + 最终 resvg **41.6%** | render 87.8% / prepare 12.2% |

> `prepare` 含 Vue SSR/unocss/HTML 解析/d3；`render` 含 Takumi 布局、光栅化、PNG 编码。

### Vue 模板解析占比（Takumi 路径）

Vue 模板在 SSR 侧只做三件事：`vueTemplateToHtml`（Vue SSR）、`inlineUnocssStyles`、HTML 解析/占位替换。实测：

| 模板 | 首次 SSR（含编译） | 暖 SSR | unocss | HTML 解析 | 合计暖 | 占 Takumi 总 p50 |
|---|---:|---:|---:|---:|---:|---:|
| `0adb4320` | 33.1ms | 0.70ms | 1.64ms | 0.41ms | **2.75ms** | ~24%（总 11.5ms） |
| `lp-histogram-panel` | 16.3ms | 1.06ms | 1.00ms | 0.41ms | **2.47ms** | ~13%（总 19.6ms） |
| `dump-table` | 40.5ms | 3.94ms | 3.20ms | 3.65ms | **10.8ms** | ~11%（总 100.5ms） |

- **Vue 模板编译是一次性的**：首次 `vueTemplateToHtml` 16–41ms（`@vue/server-renderer` 有 `ssrCompile` 缓存），之后不再编译；warm SSR 只有 0.7–4ms。
- 真正的 per-request 成本是 **Vue SSR 执行 + unocss + HTML 解析**，约 **2.5–11ms**；其中 `dump-table` 的 3.65ms 主要是 36 行 DOM 解析。
- 当前管线里这部分同样存在，但被 chart 的 resvg 成本淹没：panel 当前 1.26s 时 Vue 解析占比 <0.3%；`0adb` 当前 40.7ms 时约占 7%。
- 优化空间有限：可把 unocss 与 HTML 解析合并、缓存 className 声明表，预计省 1–3ms；不值得作为主优化项。

### 还能再快吗（实测）

- **chart 改 dpr=1**：Takumi render `ojita-depth` 19.2→**9.4ms**、`lp-histogram` 11.6→**6.7ms**；加上 prepare 约 **12–14ms**，但输出分辨率减半。
- **`dump-table` 行数**是主要成本：5/12/24/36 行的纯 render 为 **17.5/34.5/56.8/81.1ms**；分页或限制行数最有效。
- **格式**：同一台机器上 WebP/JPEG 比 PNG 慢（ojita：PNG 24ms vs WebP 70ms/JPEG 59ms；dump：PNG 100ms vs WebP 173ms/JPEG 149ms），追求速度用 PNG。
- **重复 data**：直接命中 fastcap 结果缓存，约 1ms，比任何渲染优化都有效。
- 本轮已去掉 Takumi 适配层里重复执行 d3 的问题（同一图表脚本被调两次），chart p50 有数毫秒下降。

## 视觉一致性

`bun compare.ts` 用同一 chart 场景渲染并比较（`sharp` raw RGBA）：

| 对比 | meanAbs（0–255） | 差异 >32 的像素 |
|---|---:|---:|
| satori064-resvg vs **takumi** | **0.24** | **0.23%** |
| current vs satori064-resvg | 0.11 | 0.14% |
| satori064-subset-sharp vs satori064-resvg | 0.12 | 0.00% |

- 尺寸均为 1200×630，暗像素数量接近（~606k），说明文字/图表内容一致。
- 差异主要来自文字抗锯齿、字体度量和少量布局取整，不是内容缺失。
- `out/*.png` 可直接目视对比（已 gitignore）。

## 关键结论

1. **渲染速度**：Takumi 在 chart 场景 **14.1ms**，约为当前 `480.9ms` 的 **1/34**；large 场景 **25.4ms vs 567ms**。
2. **字体子集化**：`satori064-subset-sharp` 把 chart 从 `432.4ms` 降到 `188.2ms`（约 2.3x）；主要收益来自图表 resvg 不再每次解析 8MB CJK 字体。
3. **内存**：resvg 路径在 21 次渲染后峰值增加 **+200–480MB**；Takumi **+44–48MB**（缓存正常增长，不是逐次泄漏）。
4. **Satori 版本**：0.29 → 0.64.3 在 chart 场景差异不大（受 resvg 主导），在 card 场景略有波动；真正收益需要配合字体/渲染器优化。
5. **sharp**：最终 PNG 换 sharp 可减少一部分内存增长（chart：+342 → +215MB），但图表 resvg 仍泄漏；适合作为过渡补丁，不是根治。
6. **小图**：Takumi 仍最快，但固定开销使优势收窄——64×64 **2.2ms vs 3.0ms（1.4x）**、200×120 **2.7 vs 5.6ms（2.1x）**、480×270 **7.2 vs 18.9ms（2.6x）**；sharp 在小图反而更慢。
7. **真实模板**：v0.3.0 已迁移 Takumi，生产 chart **17–54ms**、`dump-table` **125ms**；迁移前 Satori+resvg 为 1.3–2.2s（历史对比见 v0.2.3）。

## 注意事项

- 单机、单次采样结果；不同 CPU/字体/画布/并发会有差异，建议在自己的目标机器复跑。
- `takumi` 的 cold 包含 native 初始化；生产环境应在启动时预热一次。
- `takumi` 目前不在根 `package.json` 依赖中；benchmark 使用独立 `bench/package.json`，不影响 production 镜像。
- 字体子集缓存位于 `bench/.bench-cache/subsets/`；删除后首次会重新子集化。
- `current` 仅支持 chart 场景；其他场景没有等价的真实管线，使用 render-only 引擎对比。
