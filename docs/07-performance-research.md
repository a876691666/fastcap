# 07 · 技术栈调研与性能优化建议

> 调研日期：2026-12-07  
> 调研范围：GitHub / npm / 官方文档（`vercel/satori`、`thx/resvg-js`、UnoCSS、Vue SSR、Bun、`kane50613/takumi`）。  
> 说明：检索过程中未纳入任何政治相关内容，只保留技术资料。  
> 基准环境：macOS x86_64（16 核）、Bun 1.4.5、Node 22.19、`@resvg/resvg-js` 2.6.2、`satori` 0.29.0 / 0.64.3、`takumi-js` 2.22.1、`sharp` 0.35.6。  
> 基准模板：仓库 `examples/bar-chart`（1200×630，`dpr: 2`，18 个中文轴标签，1 个图表槽位）。
>
> 配套文档：[08 内存管理](08-memory-management.md)、[09 字体加载](09-font-loading.md)、[benchmark](../bench/README.md)。
>
> **更新（v0.3.0）**：生产渲染器已切换为 Takumi；本文的 `current`/Satori 数据是迁移前基线，保留用于对比。

---

## 0. 结论（TL;DR）

| 优先级 | 问题 | 实测证据 | 建议 |
|---|---|---|---|
| **P0** | `@resvg/resvg-js` 每次渲染保留整张 RGBA 缓冲，GC 不回收，长跑有 OOM 风险 | 真实模板连跑 10 次：RSS `47 → 203MB`（+156MB）；100 次 1600×1200 渲染：RSS `29 → 1044MB`；`Bun.gc(true)` / `gc()` 均无效；对应当前未关闭的 [resvg-js #421](https://github.com/thx/resvg-js/issues/421) | **止血**：渲染管线放进可回收 Worker/子进程（按次数/内存重建）；**根治**：换掉 resvg（Takumi 或 sharp） |
| **P0** | 图表栅格化时 CJK 字体加载/逐 `<text>` 成本极高 | 真实模板 chart resvg **156–211ms**（其中 `new Resvg` 字体加载 136ms）；18 个中文标签 96–156ms，20 个合成标签 307–424ms，60 个 464ms；纯 Latin 20 个仅 29ms | 按字符子集化字体：**49ms 子集 + 21ms 渲染**（全量 458ms），并用 charset 缓存；无 CJK 时不要加载 CJK 字体 |
| **P0** | 结果缓存无单飞、写入时 O(n) 扫盘、无字节上限 | 500 条时每次 `set` 的 eviction 扫描 **15.6ms**；并发相同 key 会重复渲染；字体变更不会失效缓存 | 单飞 Promise + 内存索引/批量淘汰 + 字节上限 + 字体指纹进 key |
| **P1** | Satori 0.29 落后 35 个 minor，官方有 ~2x 性能改进 | 该模板 warm：0.29 **9.6ms** → 0.64 **7.2ms**；20 行卡片 **25.7 → 16.6ms**；官方 0.38.1 称 ~2x；另有 0.55 WOFF2、0.57/0.60 布局裁剪、0.64 inline SVG text | 升级到 0.64.x，先补**视觉回归测试**；注意 `div` 默认 `display:block` 与现有 auto-flex 补丁的冲突 |
| **P1** | 模板包每次 `mkdtemp` + 写盘 + 新路径 import，d3 执行 34ms | 固定模块路径后 `runChartScript` **1.5–3ms**（首次 149ms） | 内容寻址包目录（hash→固定路径），复用包目录与 ESM 模块缓存 |
| **P1** | 主线程 CPU 串行、无背压/整体超时 | satori + resvg 均为同步 CPU 工作；`RENDER_WORKERS` 只覆盖 render.js | Worker/子进程池；`renderAsync` + 并行图表；请求信号量；整体超时 |
| **P2** | 渲染器架构可整体替换 | Takumi 实测：1200×630 含 18 个图表标签 **9.1ms**；1600×1200 **14.5ms**；200 次渲染 RSS 稳定 103MB | 做 Takumi PoC；Vue SSR HTML → Takumi，图表 SVG 直接作为 `<img>`；移除 satori+resvg |
| **P2** | 静态资源无缓存头/无压缩；Bun 无内建压缩 | 管理前端 Monaco 全量引入；`Bun.serve` 目前不做 gzip/br | Bun 1.4 `routes`/`Bun.file` 的 ETag/304；hashed asset `immutable`；预压缩 br/gz；Monaco 按需/懒加载 |

---

## 1. 版本与生态现状

| 依赖 | 当前 | 最新（2026-12） | 关键变化 / 备注 |
|---|---|---|---|
| `satori` | `^0.29.0` | **0.64.3** | 0.38.1 ~2x、0.55 WOFF2、0.57.1 跳过隐藏元素布局、0.60.2 画布外裁剪、0.64 支持 inline `<svg>` 内 `<text>` 转 path |
| `@resvg/resvg-js` | `^2.6.2` | **2.6.2**（2.7.0-alpha.2） | 最新稳定版仍是 2024-03 的 2.6.2；2.7 alpha 同样存在内存问题；无字体库缓存 API |
| `@unocss/core` / `preset-wind` | `^66.8.0` | **66.14.0** | `@unocss/preset-wind` 已标记 deprecated，改名为 `@unocss/preset-wind3` |
| `vue` | 3.5.41（前端 ^3.5.0） | **3.5.47** | SSR 侧 `@vue/server-renderer` 自带模板编译缓存，模板重复渲染不是瓶颈 |
| `linkedom` | 0.18.13 | 0.18.15 | 小版本 |
| `node-html-parser` | 9.0.1 | 9.0.15 | 小版本 |
| Bun（CI） | 1.3.14 | **1.4.5** | 1.4 新增 `routes` 目录静态服务（ETag/304/Range）；`reusePort`、`Bun.hash`、`Bun.gc` 为既有能力 |
| Bun（Docker） | `oven/bun:1-alpine`（浮动） | — | 与 CI 1.3.14 不一致，建议锁版本 |
| `takumi-js` | — | **2.22.1** | Rust 渲染引擎，MIT/Apache，含 linux-x64/arm64 的 gnu/musl 预编译 |

来源：[satori releases](https://github.com/vercel/satori/releases)、[satori 0.38.1 (#848)](https://github.com/vercel/satori/issues/848)、[resvg-js](https://github.com/thx/resvg-js)、[unocss preset-wind](https://www.npmjs.com/package/@unocss/preset-wind)、[Takumi](https://github.com/kane50613/takumi)、[Bun 1.4](https://bun.com/blog/bun-v1.4)。

---

## 2. 实测基线

### 2.1 真实模板端到端（`examples/bar-chart`）

在 Bun 1.4.5 下直接调用 `renderPackage`（无缓存）：

| 指标 | 数值 |
|---|---|
| 首次渲染（含 worker/字体冷启动） | **692ms** |
| warm 渲染（第 2–10 次） | **321–337ms** |
| 10 次渲染 RSS | `47 → 203MB`（+156MB，GC 后仍 ~200MB） |
| 输出 | PNG 41–42KB（1200×630，图表 PNG 以 dpr=2 内嵌） |

> 注：后续用 [`bench/run.ts`](../bench/README.md) 在独立子进程中复跑（10 次 warm）得到 `current` p50 约 **458–481ms**；本文早期数字来自同机不同采样批次，趋势一致。**基准数字以 [bench/RESULTS.md](../bench/RESULTS.md) 为准**。

### 2.2 管线阶段拆解（warm，5 次平均）

| 阶段 | 耗时 | 占比 | 说明 |
|---|---:|---:|---|
| `chartSvgToDataUri`（resvg 光栅化图表） | **156–211ms** | ~50–55% | 其中 `new Resvg` 字体加载 **135.8ms**，render 3.5ms，PNG 编码 17ms |
| 最终 `svgToPng`（resvg 转整页 PNG） | **52–102ms** | ~15–25% | 1200×630，SVG 54KB；render 32ms + PNG 编码 20ms |
| `satori` 布局 | 10–40ms | ~5–10% | warm 约 10ms；40ms 样本含字体首次解析 |
| `runChartScript`（d3，worker） | **34ms** | ~9% | 固定模块路径后 **1.5–3ms** |
| `loadPackage` 写临时目录 | 3.2ms | ~1% | 内容寻址复用可省 |
| `inlineUnocssStyles` | 1.1ms | <1% | |
| `parseTemplate` | 0.5ms | <1% | |
| `loadFonts` | 3.0ms | ~1% | 读盘有缓存 |
| `cleanup` | 1.6ms | <1% | |

> 结论：**resvg 两次光栅化合计占 ~55–75%**；其中图表侧主要是 CJK 字体加载，最终 PNG 侧主要是矢量渲染 + PNG 编码。

### 2.3 关键微基准

**Satori 版本（同一模板，warm）**

| 场景 | 0.29 | 0.64.3 | 提升 |
|---|---:|---:|---:|
| 真实 bar-chart 模板 | 9.6ms | 7.2ms | 1.33x |
| 20 行中文卡片 | 25.7ms | 16.6ms | 1.55x |
| 首次渲染（1 个 CJK 字体） | — | 160ms | 之后 3–4ms |
| 首次渲染（4 个字体，17MB） | — | 266ms | RSS 197MB（1 个字体时 142MB） |

**resvg 字体/文本成本（18–60 个中文标签）**

| 场景 | 耗时 |
|---|---:|
| 18 个中文标签（真实图表） | 96–156ms |
| 20 个中文标签（合成 SVG） | 307–424ms |
| 60 个中文标签（合成 SVG） | 464ms |
| 20 个 Latin 标签 | 29ms |
| 同一图表，换成子集字体（18 字符，11KB） | **21ms**（全量 458ms） |
| 子集化本身（7.9MB → 11KB，18 字符） | 49ms |

**resvg 内存（每张图保留 RGBA 缓冲）**

| 场景 | RSS 变化 |
|---|---:|
| 100 × 1600×1200（RGBA 7.68MB） | `29 → 1044MB`（约 +10MB/张） |
| 300 × 1080×284 | `29 → 746MB`（约 +2.4MB/张） |
| 30 × 1600×1200 在 Worker 内 | `2 → 241MB`；terminate 后 ~239MB，**下一轮不再叠加** |
| 100 × 1600×1200 在 Worker 内 | `2 → 768MB`；terminate 后 ~766MB，下一轮复用该峰值 |
| `Bun.gc(true)` / Node `global.gc()` | 不下降 |
| `@resvg/resvg-wasm` 30 × 1600×1200 | `45 → 310MB`，且 ~91ms/张 |
| `sharp`（librsvg）30 × 1600×1200 | `13 → 25MB`，~18ms/张 |

> resvg 的问题不是“泄漏几个对象”，而是**每张渲染结果的像素缓冲没有及时释放**；官方 issue [#421](https://github.com/thx/resvg-js/issues/421) 仍 open。PR [#393](https://github.com/thx/resvg-js/pull/393) 尝试用 `napi_adjust_external_memory` 让 GC 感知外部内存，但 2.6.2 稳定版与 2.7 alpha 实测均未解决，Bun 下 `Bun.gc(true)` 也无效。

**Takumi（Rust，替代 satori+resvg 的候选）**

| 场景 | 冷启动 | warm | 内存 |
|---|---:|---:|---|
| 800×600 中文卡片（20 行） | 1.5s（native 初始化） | 9.7ms | — |
| 1200×630 + 18 个图表标签 | 76ms | **9.1ms** | 50 次后 104→125MB |
| 1600×1200 + 图表 | 82ms | **14.5ms** | 50 次后 143→188MB |
| 200 次 1200×630 | — | — | 66→103MB，稳定 |
| 图表 SVG 作为 `<img>`，文字是否渲染 | — | 是（dark pixels 2270） | — |

**缓存**

| 操作 | 耗时 |
|---|---:|
| 500 条缓存 `set` 时 eviction 全量扫描 | 15.6ms |
| 缓存 `get`（meta + 数据两次读） | 0.095ms |

---

## 3. 优化项与落地方案

### P0-1 内存止血：resvg 原生缓冲不可回收

**现象**

- 真实模板每次 warm 渲染 RSS 约 +7MB；10 次 +156MB；100 次可达 ~1GB 级别。
- 容器常见 1GB 内存限制下，**约 100–150 次未命中缓存的新数据渲染即可能 OOM**。
- 结果缓存只能减少“同 data 重复请求”，对每次 data 都变化的业务（图表/报表/用户卡片）无效。

**方案（按推荐顺序）**

1. **把整条渲染管线放进可回收 Worker / 子进程池**（立即止血）
   - 现有 `execute.ts` 的 Worker 只跑 render.js；把 satori + resvg + d3 一起放进去。
   - 每处理 N 次（如 10–20 次）或 RSS 超阈值（如 350MB）后 `terminate()` 并重建。
   - 实测：30 次 1600×1200/Worker → 峰值 241MB，之后各轮稳定；说明**重建能阻止持续增长**，但不会把峰值还给 OS，所以 N 要按容器限额设定。
   - 同时获得多核并行与崩溃隔离；代价是每 Worker 一份字体/运行库内存（约 +100–150MB/Worker）。
   - resvg 在 Bun Worker 内已验证可用；Satori 为纯 JS + WASM，理论上可在 Worker 运行，需先做一次 PoC 验证。

2. **最终 PNG 换成 `sharp`**（低改造止血）
   - Satori 输出默认 `embedFont: true`，文字已经是 `<path>`，最终 resvg 不需要字体；`sharp` 走 librsvg，30 × 1600×1200 内存稳定在 ~25MB。
   - 注意：sharp 对 `<text>` 的字体解析走 fontconfig，图表 SVG（含 `<text>`）不适合直接交给 sharp，除非配置自定义 fontconfig；因此**只替换最终整页 PNG**是低风险做法，图表侧仍需处理。
   - 代价：新增 native 依赖（数十 MB）；输出 PNG 像素可能略有差异，需要视觉回归。

3. **根治：替换 resvg（Takumi 或等价 Rust 渲染器）**
   - Takumi 200 次渲染内存稳定；直接把整页 HTML 渲染成 PNG，不再需要 resvg。
   - 见第 4 节。

**不建议**

- 不要指望 `Bun.gc(true)`：实测每张图后强制 GC，RSS 仍线性增长。
- 不要换 `resvg-wasm`：同样增长且更慢（~91ms/张）。
- 不要盲目升 2.7 alpha：实测同样保留缓冲。
- 不要用“容器 OOM 后重启”当方案：请求会直接失败，且缓存/模板状态受影响。

**验证方法**

- 压测 200 次不同 data 的渲染，采样 `process.memoryUsage().rss`；要求峰值稳定在设定阈值内。
- 在 CI 加 soak test：例如 50 次真实模板渲染后 RSS < 400MB。

---

### P0-2 图表栅格化：CJK 字体加载与逐 `<text>` 成本

**现象**

- 图表 SVG 含中文标签时，`new Resvg(..., { fontFiles: [...4 个字体] })` 的构造阶段约 **136ms**，且标签越多越慢（20 个标签 ~300ms；60 个 ~460ms）。
- 纯 Latin 标签同样 20 个仅 ~29ms，差 ~10x。
- 根因：resvg 每次实例化都会新建 fontdb 并解析字体；文本渲染阶段还会反复访问字体（[resvg-js #367](https://github.com/thx/resvg-js/issues/367)），官方建议做 glyph cache。

**方案**

1. **按需字体（零依赖，先做）**
   - 扫描 chart SVG 的文本内容：
     - 若无 CJK（含数字/拉丁），只传 Latin 字体（或只传 `NotoSans-Regular/Bold`），可省 ~100ms/图。
     - 若有 CJK，再加载 `NotoSansSC-*`。
   - 同时按 `font-weight` 只传实际使用的字重。
   - 默认字体目录里 `NotoSans-Regular/Bold` 与 `NotoSansSC-*` 有重叠（SC 覆盖拉丁），可考虑默认只保留 SC 两个文件，减少冷启动解析与 RSS。

2. **运行时字体子集化（收益最大）**
   - 提取图表 SVG 中所有文本字符（`<text>`/`<tspan>`），对每个需要的字体做子集：
     ```ts
     const chars = [...new Set(texts.join(''))].join('');
     const subset = await subsetFont(fontBuffer, chars, { targetFormat: 'truetype' });
     // 写入临时文件（resvg 只接受路径），或按 charset hash 缓存
     ```
   - 实测：7.9MB → 11KB（18 字符），子集耗时 **49ms**；resvg 渲染从 **458ms → 21ms**。
   - 用 `(fontPath + mtime + charsetHash)` 做缓存键，LRU 保存子集文件；同字符集重复请求直接复用（0ms 子集）。
   - 注意：子集只覆盖当前图表用到的字符；后续数据出现新字符时必须重新子集，不能复用错误子集。
   - 依赖：`subset-font`（harfbuzzjs WASM）约 1–2MB；或用 `fontkit`/`hb-subset` 自行封装，缓存解析结果可进一步降低子集耗时。

3. **并行光栅化**
   - 当前 `for (const slot of slots)` 是串行；多个图表槽位时可并行。
   - 把 `svgToPng` 改为 `renderAsync`（resvg-js 2.6.2 已提供），4 个并发实测 **1194ms → 731ms**（16 核机器，受线程池限制）。
   - `<Chart>` 组件的 `for (const ref of refs) await resolveChart(...)` 同样可 `Promise.all`（加并发上限，避免打爆 Worker 池）。

4. **图表 dpr 可调**
   - `dpr` 只影响图表位图分辨率；当前默认 2。若最终输出是 1x，图表 dpr=1 可把 render+PNG 从 ~20ms 降到 ~5ms（字体加载仍是主要成本，需先子集化）。
   - 建议按模板/调用方暴露 `dpr: 1` 选项，而不是全局改默认。

**不建议**

- 不要把含 `<text>` 的图表 SVG 直接作为嵌套 `<image>` 丢给 resvg：实测 resvg 会渲染嵌套 SVG 的图形，但**丢弃其中的 `<text>`**（dark pixels = 0），图表标签会消失。除非先把文字转成 `<path>`。

---

### P0-3 缓存层：单飞、索引、字节上限、字体指纹

**现状问题**

- `cache.ts` 的 `evict()` 每次 `set` 都 `readdir` 并读取全部 `.json`：500 条时 **15.6ms/次**，高并发写会放大。
- 无 single-flight：N 个相同 key 并发请求会同时渲染 N 次（例如 10 个相同请求 = 10 × 325ms）。
- 无总字节上限：`RENDER_CACHE_MAX=500` 只限条数，PNG 尺寸大时磁盘不可控。
- key 只包含 `data + files + options`，**不包含字体文件**；替换 `fonts/` 后旧图不会失效。
- `get` 读 meta + 数据两次；命中路径可以更快。

**方案**

1. **单飞（single-flight）**
   ```ts
   const inflight = new Map<string, Promise<RenderResult>>();
   // key 计算后：
   if (inflight.has(key)) return inflight.get(key)!;
   const p = doRender().finally(() => inflight.delete(key));
   inflight.set(key, p);
   return p;
   ```
   放在 `renderPackage` / chart 模板渲染外层，注意 `captureStages` 不缓存。

2. **内存索引 + 批量淘汰**
   - 启动时读一次目录，维护 `Map<key, {ext, contentType, at, size}>`；`set/get` 更新内存；按 `at` 排序淘汰，批量 `unlink`（例如超过上限 10% 再淘汰）。
   - 或直接用 `bun:sqlite`（WAL）存 `key/content_type/at/size/data`，TTL 与条数/字节淘汰都是一条 SQL；多进程（`reusePort`）下也安全。
   - 加 `RENDER_CACHE_MAX_BYTES`（如 512MB），按字节 LRU。

3. **字体指纹**
   - 启动时或 `fonts/` mtime 变化时计算 `fontSignature = hash(文件名+size+mtime)`，加入 cache key。
   - 同样可把 `RENDER_FONTS_DIR` 的字体列表缓存，避免每次 `defaultFontPaths()` 都 `readdir`。

4. **HTTP 层**
   - 缓存 key 同时作为 `ETag`（如 `"<md5>"`）；支持 `If-None-Match` → `304`，省带宽。
   - 目前 `Cache-Control: no-store`；可保持，但 ETag 仍可用于条件请求。
   - 建议响应头加 `X-Render-Time-Ms`（已有）与 `X-Cache`（已有），再加 `X-Cache-Key` 便于排查。

5. **哈希**
   - `contentKey` 用 `createHash('md5')`；可换成 `Bun.hash`（wyhash，非加密、快）或 `Bun.CryptoHasher`（需要加密强度时）。模板+data 通常只有 KB 级，收益是微优化，但实现简单。
   - 参考：[Bun Hashing](https://bun.com/docs/runtime/hashing)。

---

### P1-1 Satori 升级：0.29 → 0.64.x

**收益**

- 官方 0.38.1 报告 ~2x（[#848](https://github.com/vercel/satori/issues/848)），0.21 有 ~10%，0.33.1 有 ~12%，0.33.2 改进字体缓存，0.57.1 跳过隐藏元素布局，0.60.2 裁剪画布外内容。
- 本项目实测：真实模板 9.6→7.2ms；20 行卡片 25.7→16.6ms（内容越多收益越明显）。
- 新能力：WOFF2（0.55）、`display:block/grid`、`position:fixed/z-index`、表格、更接近浏览器的文本排版、inline `<svg>` 内 `<text>` 转 `<path>`（0.64，0.29 会直接抛错）、`onNodeDetected` 修复 inline 元素盒模型（[#865](https://github.com/vercel/satori/issues/865)）。
- `onNodeDetected` 在 0.64 仍存在（已核对源码 `src/satori.ts`），当前 auto-height 裁剪逻辑可保留。

**迁移注意事项**

1. **默认 `display` 变化**：0.64 的裸 `<div>` 默认 `block`；当前 `html.ts` 对“含元素子节点的 div”自动补 `display:flex`。升级后这个补丁会让旧模板保持 flex 行为，但可能与新布局语义不一致。
   - 建议：升级时保留补丁，先保证视觉一致；随后用视觉回归评估是否移除，改为浏览器式 block 布局。
2. **视觉回归**：现有测试只断言“能渲染/字节数”，没有像素对比。升级前应加 golden-image 测试（至少 5–10 个代表模板，`pixelmatch` 阈值），否则布局变化无法发现。
3. **CJK 断行/字距**：0.64 文本排版实现变化，长中文段落可能出现断行差异，需覆盖长文本模板。
4. **inline SVG**：0.64 支持 `<text>` 转 path，可用于把图表 SVG 内联进 Satori；但 0.29 不支持，升级后才能用。
5. **`unocss`**：`@unocss/preset-wind` 已 deprecated，升级到 66.14 + `preset-wind3` 时需回归工具类输出；当前静态展开逻辑可保持不变。

**升级步骤**

1. 固定当前输出：为 5–10 个模板生成 golden PNG。
2. 升 `satori` 到 `0.64.3`（以及 `@unocss/*` 到 66.14 / `preset-wind3`）。
3. 跑 `bun run test` + 视觉对比；重点看 flex/block、auto-height、中文断行、图表尺寸。
4. 通过后去掉不再需要的兼容代码（可选）。

---

### P1-2 并发、隔离与超时

**现状**

- satori 与 resvg 都在主线程同步执行；一个 325ms 的渲染会阻塞整个 HTTP 事件循环。
- `RENDER_WORKERS` 只控制 render.js worker，不覆盖 satori/resvg。
- 没有整体渲染超时（`RENDER_TIMEOUT_MS` 只作用于 render.js），恶意/异常模板可长时间占住主线程。
- 没有并发上限/背压；突发流量会排队并放大内存。

**方案**

1. **Worker/子进程池承载整条管线**
   - 每 Worker 处理 N 次后重建（配合 P0-1 内存止血）。
   - 主线程只做 HTTP 与调度；Worker 崩溃/超时可 `terminate` 并重建，避免拖垮服务。
   - 注意：每个 Worker 会加载一份字体（~100–200MB RSS），池大小需按内存预算设定（例如 2–4）。
   - 如需多核且不想改 Worker：`Bun.serve({ reusePort: true })` 起多个进程（Linux only），但每进程同样有字体内存，且共享缓存目录需要 SQLite/文件锁。

2. **整体超时**
   - 在调度层用 `Promise.race` + 计时器；超时后终止 Worker（satori/resvg 无法从外部中断）。
   - 这也解决“模板写死循环/超大画布”导致的资源占用。

3. **背压**
   - 信号量限制同时渲染数（如 `max(2, cpu/2)`）；超过阈值返回 `429/503`，而不是无限排队。
   - 暴露队列深度/等待时间指标。

4. **并行图表**
   - 见 P0-2 的 `renderAsync` + `Promise.all`（带并发上限）。
   - 多个 `<Chart>` 目前串行 `await`，可并行；注意 Worker 池容量与字体内存。

5. **进程/Worker 崩溃隔离**
   - resvg 有 panic 风险（[#426](https://github.com/thx/resvg-js/issues/426)），原生 panic 可能终止进程；Worker/子进程隔离可降低影响。
   - 若采用 Takumi，官方明确 native panic 会 abort 进程，建议同样放子进程/Worker。

---

### P1-3 模板包与 ESM 模块缓存

**现状**

- 每次 `renderPackage` 都 `mkdtemp` + 写 manifest/template/render.js，再在新路径 `import(render.js)`；模块缓存永远不命中。
- 实测：同一 render.js 固定在稳定路径后，`runChartScript` 从 **34ms → 1.5–3ms**（首次 149ms 冷启动）。
- 这也解释了 worker 需要 `RENDER_WORKER_MAX_JOBS=500` 回收：模块缓存随临时路径无限增长。

**方案**

1. **内容寻址包目录**
   - `pkgHash = hash(files)` → `.render-cache/pkgs/<hash>/`。
   - 目录已存在则直接复用，不再写盘；按 LRU/数量清理旧目录。
   - 模板更新 → hash 变 → 新目录 → 新模块，天然避免 stale module。
2. **稳定 import 路径**
   - worker 内 `import(pathToFileURL(join(pkgDir, 'render.js')).href)`，同一内容复用模块缓存。
   - 可显著降低 d3 执行时间与 worker 内存增长，减少 `MAX_JOBS_PER_WORKER` 回收频率。
3. **模板文件内存缓存**
   - `renderTemplate` 每次读 3 个文件（manifest/template/render.js）；按 `(id, mtime)` 缓存，缓存命中时省 3 次 IO。
4. **合并 HTML 解析**
   - `inlineUnocssStyles` 先 `parse` + `toString`，`pipeline` 再 `parse` 一次；可改为在同一 `node-html-parser` 根节点上先应用 unocss，再 `parseTemplate`/`rootToSatori`，省一次解析与序列化（约 1–2ms，低优先级）。
5. **unocss 结果缓存**
   - 按“排序后的 className 集合”缓存生成的声明表；模板重复渲染时省 CSS 解析（当前 ~1ms，低优先级）。

---

### P1-4 冷启动与字体内存

**实测**

| 字体数 | 首次 satori | 之后 | RSS |
|---|---:|---:|---:|
| 1 个 CJK | 160ms | 3–4ms | 142MB |
| 2 个 CJK | 249ms | 4ms | 179MB |
| 4 个（Latin+CJK） | 266ms | 3ms | 197MB |

**建议**

- **按需加载**：解析模板中的 `font-family`（unocss 展开后）与 `font-weight`，只传实际使用的字体族/字重。
- 默认字体目录可考虑只保留 `NotoSansSC-Regular/Bold`（覆盖拉丁），把 `NotoSans-*` 作为可选；或在 `FAMILY_ALIASES` 中把 `Noto Sans` 映射到 SC，减少一个字体文件。
- 启动时预热一次渲染（加载字体、初始化 worker、初始化 Satori/Takumi native），避免首个业务请求承担 700ms 冷启动。
- `defaultFontPaths()` 每次 `readdir`，可按目录 mtime 缓存列表。

---

### P1-5 HTTP 与静态资源

**现状**

- `serveFrontendAsset` 每次读文件，无 `Cache-Control`/`ETag`；Vite 产物是 hash 文件名，本可长期缓存。
- `Bun.serve` 没有内建 gzip/brotli（[bun#2726](https://github.com/oven-sh/bun/issues/2726)）；Monaco 全量引入使前端 JS 很大。
- 渲染响应 `Cache-Control: no-store`，无 ETag；重复请求无法 304。

**方案**

1. **静态资源**
   - 使用 Bun 1.4 的 `routes` 目录静态服务（`{ dir }`），自动处理 Content-Type/ETag/Last-Modified/304/Range；或至少给 hashed asset 加 `Cache-Control: public, max-age=31536000, immutable`。
   - 参考：[Bun 1.4](https://bun.com/blog/bun-v1.4)、[Bun Routing](https://bun.com/docs/runtime/http/routing)。
2. **压缩**
   - 构建时预压缩 `.br`/`.gz`，按 `Accept-Encoding` 返回；或引入轻量压缩中间件。
   - 图片/字体已是压缩格式，跳过。
3. **渲染结果 ETag**
   - 用 cache key 作为强 ETag；`If-None-Match` 命中直接 304，节省带宽（不省渲染，因为缓存已命中）。
4. **静态路由 Response 缓存**
   - 固定响应（`/health`、前端 index）可用 `Response` 静态路由，Bun 会缓存并优化分发（官方称 ~15% 提升）。

---

### P1-6 前端（管理界面）

- `frontend/src/main.js` 全量 `import * as monaco from 'monaco-editor'`，并注册 json/css/html/ts 全部 worker；Monaco 全量包通常数 MB。
- 建议：
  - 用 `defineAsyncComponent` 懒加载编辑器，首屏只加载列表；
  - 只 import 需要的语言（`json`、`javascript`、`html`、`css`）与 `editor.api`，按需注册 worker；
  - 构建时开启 brotli/gzip 预压缩；
  - Ant Design Vue 可按需引入（Vite 下 `unplugin-vue-components`），减少首屏 JS。
- 这部分不影响渲染 API，但影响管理界面首屏与带宽。

---

## 4. P2：用 Takumi 替换 satori + resvg（战略选项）

### 4.1 为什么值得评估

- **一个 Rust 引擎**：HTML/JSX → 图像/SVG/PDF，Blink 风格布局（flex/grid/block/table/float），HarfRust 文本排版，不依赖 Chromium。
- **进程级缓存**：字体只解码一次、glyph/图片/样式表缓存（默认 128MiB 池），可跨请求复用。
- **自动字体子集**：官方说明每次 render 只注册内容用到的字体子集，正好解决本项目的 CJK 字体成本。
- **原生并行**：native renderer 在 worker 线程并行处理多个 render，单进程即可用多核。
- **内存稳定**：实测 200 次渲染 RSS 66→103MB；没有 resvg 的像素缓冲保留问题。
- **输出格式**：PNG/JPEG/WebP/ICO/raw/SVG；支持 `devicePixelRatio`、`signal`、自动高度（省略 height）。
- **HTML 字符串输入**：`render(html, options)` 直接接收 HTML，现有 Vue SSR + unocss 的输出可以基本原样接入。
- **图表**：官方 Charts 文档明确支持把 ECharts/d3 等生成的 SVG 字符串作为 `<img src={svg}>`，并读取 SVG 内文本加载字体（实测中文标签可渲染）。
- **平台**：npm 包包含 `linux-x64/arm64` 的 gnu 与 musl 预编译，Alpine 可用；许可证 MIT/Apache。

来源：[Takumi](https://github.com/kane50613/takumi)、[从 satori 迁移](https://takumi.kane.tw/docs/migration/satori)、[Charts](https://takumi.kane.tw/docs/charts)、[Caching](https://takumi.kane.tw/docs/caching)、[Performance](https://takumi.kane.tw/docs/performance)、[render()](https://takumi.kane.tw/docs/reference/render)。

### 4.2 本项目实测（同一台机器）

| 场景 | 当前（satori 0.29 + resvg 2.6.2） | Takumi 2.22.1 |
|---|---:|---:|
| 1200×630，18 个中文图表标签，整页 | **325ms**（warm，含 d3） | **9.1ms**（warm，不含 d3 SVG 生成） |
| 1600×1200，中文卡片 + 图表 | 约 300ms+ | **14.5ms** |
| 内存 | 每次 +~7MB，GC 不回收 | 200 次稳定 103MB |
| 输出 | PNG | PNG / WebP / SVG |
| 图表标签 | resvg 光栅化（字体加载 136ms+） | 作为 `<img src=SVG>` 直接绘制（字体缓存/子集） |

> 注：Takumi 进程内第一次调用可能包含 ~1.5s 的 native 初始化/模块加载；同进程冷启动约 76–82ms，warm 9–15ms。建议启动时预热一次。d3 生成 SVG 的时间未计入 Takumi 的 9.1ms（固定模块路径约 2ms）。

**真实模板复测**（eve-mission-rust 的 5 个 render-templates，含 d3/图表/Vue+Chart）：

| 模板 | 当前 p50 | Takumi p50 | 加速 |
|---|---:|---:|---:|
| `0adb4320` | 35–41ms | 11–12ms | ~3.5x |
| `ojita-depth` | 2.1–2.2s | 28–31ms | 69–78x |
| `lp-histogram` | 1.46–1.49s | 23–26ms | 56–64x |
| `lp-histogram-panel` | 1.26–1.52s | 20–29ms | 53–64x |
| `dump-table` | 369–446ms | 100–120ms | 3.7x |

chart 模板输出基本像素级一致；Vue 模板高度差 0.2–5.3%、meanAbs 5.3–11.0（字体度量/行高差异）。详见 [bench/RESULTS-real-templates.md](../bench/RESULTS-real-templates.md)。

### 4.3 迁移路径（建议先 PoC）

1. **PoC（1–2 天）**
   - 保留 Vue SSR + unocss，产出 HTML 字符串。
   - 用 Takumi `render(html, { width, height, fonts })` 渲染 10 个代表模板。
   - 图表：把 d3 SVG 作为 `<img src="data:image/svg+xml;base64,...">` 注入 HTML。
   - 对比：像素差异（`pixelmatch`）、文字断行、图表标签、透明背景、auto-height、PNG/WebP 体积、并发与 RSS。
2. **替换管线**
   - `pipeline.ts`：satori → `render`；`svgToPng` 删除；`format:'svg'` → `renderSvg`。
   - `chart.ts`：图表模板单独渲染时，用 Takumi 渲染包着 SVG 的 HTML，或直接返回 SVG（`format:'svg'`）。
   - `fonts.ts`：`LoadedFont[]` 直接传给 Takumi；利用其进程级字体缓存。
   - 省略 `height` → 自动高度，删除 20000px 画布 + `cropSvgHeight` 的 hack。
3. **兼容性处理**
   - `html.ts` 的 auto `display:flex` 补丁：Takumi 默认 block，先保留补丁保证旧模板；再逐模板迁移到显式 flex。
   - `unocss` 静态展开保持不变。
   - `data-chart`/`<Chart>` 注入保持，只是注入物从 PNG data URI 变成 SVG data URI（或继续 PNG）。
4. **风险与对策**
   - **native panic 会 abort 进程**（官方文档明确）：把 Takumi 渲染放子进程/Worker，超时/崩溃可回收。
   - **CSS/布局差异**：必须做视觉回归；建议先在非核心模板灰度。
   - **native 依赖体积**：`@takumi-rs/core` 约 14MB；相比 Chromium 仍很小，Alpine musl 有预编译。
   - **版本节奏**：2.x 迭代较快，锁定版本并保留回退路径。
   - **字体行为**：Takumi 不读系统字体，必须显式传字体；与当前策略一致。
5. **回退**
   - 保留旧管线开关（环境变量 `RENDER_ENGINE=satori|takumi`），灰度对比后再全量。

### 4.4 如果暂不迁移

- 先用 **Worker 回收 + 字体子集化 + sharp 最终 PNG** 组合止血：
  - Worker 回收解决内存；
  - 子集化把图表侧 156–211ms 降到 ~25ms；
  - sharp 替换最终 resvg，减少一次泄漏源与 ~20–50ms。
- 这套组合可在不引入 Takumi 的情况下把真实模板从 ~325ms 降到 ~80–120ms，并把内存控制住；但仍不如 Takumi 的 ~10ms。

---

## 5. 不建议的做法

1. **`embedFont: false`**：Satori 输出 `<text>`，最终 resvg 必须做文字排版（需要字体、逐 text 解析），实测会把最终 PNG 从 ~20ms 推到数百 ms；SVG 体积虽小，但得不偿失。保持默认 `embedFont: true`。
2. **把含 `<text>` 的图表 SVG 作为嵌套 `<image>` 交给 resvg**：resvg 会丢弃嵌套 SVG 内的 `<text>`（实测 dark pixels=0），图表标签消失。
3. **依赖 `Bun.gc(true)` 解决 resvg 内存**：实测无效。
4. **`resvg-wasm` 替代 native**：同样增长，且 ~5x 慢。
5. **盲目升级 resvg 2.7 alpha**：当前 2.7.0-alpha.2 同样复现内存问题。
6. **仅靠结果缓存**：只对完全相同 data 有效；每次 data 变化的业务仍会持续泄漏。

---

## 6. 建议实施顺序

**第 1 周（止血）**

1. 加内存/耗时监控（RSS、渲染 p50/p95、缓存命中率）。
2. 把整条管线搬进可回收 Worker（先 2 个 Worker，按 10–20 次或 350MB 重建），验证 200 次渲染 RSS 曲线。
3. 缓存加 single-flight（防止并发重复渲染）。

**第 2–3 周（降本）**

4. 图表字体按需 + 子集化（charset 缓存），并行化图表渲染。
5. 内容寻址包目录 + 稳定模块路径。
6. 缓存内存索引/批量淘汰/字节上限 + 字体指纹。

**第 4–6 周（升级与验证）**

7. 加 golden-image 视觉回归测试。
8. 升级 Satori 0.64.x（+ unocss preset-wind3），跑视觉回归。
9. 静态资源 ETag/immutable/压缩；Bun 版本锁定 1.4.5。

**第 2 个月（架构）**

10. Takumi PoC（10 个模板 + 图表 + 内存/并发），决定是否全量替换。
11. 若替换：`RENDER_ENGINE` 灰度开关 + 子进程隔离 + 回退预案。

---

## 7. 参考链接

**Satori**

- [vercel/satori](https://github.com/vercel/satori)
- [Releases（0.38.1 ~2x、0.55 WOFF2、0.57/0.60 布局优化）](https://github.com/vercel/satori/releases)
- [#848 Speed up rendering about 2x](https://github.com/vercel/satori/issues/848)
- [#590 Global fonts / 2x faster](https://github.com/vercel/satori/issues/590)
- [#713 Cache font resolver](https://github.com/vercel/satori/issues/713)

**resvg-js**

- [thx/resvg-js](https://github.com/thx/resvg-js)
- [#367 Frequent font file I/O](https://github.com/thx/resvg-js/issues/367)
- [#421 render() output image never freed](https://github.com/thx/resvg-js/issues/421)
- [PR #393 aggressive GC / external memory](https://github.com/thx/resvg-js/pull/393)
- [#426 catch panics in Resvg constructor](https://github.com/thx/resvg-js/issues/426)

**Takumi**

- [kane50613/takumi](https://github.com/kane50613/takumi)
- [从 satori 迁移](https://takumi.kane.tw/docs/migration/satori)
- [Charts（SVG 图表）](https://takumi.kane.tw/docs/charts)
- [Fonts（子集/复用）](https://takumi.kane.tw/docs/fonts)
- [Caching（进程级缓存）](https://takumi.kane.tw/docs/caching)
- [Performance](https://takumi.kane.tw/docs/performance)
- [render() 选项](https://takumi.kane.tw/docs/reference/render)

**Bun**

- [Bun 1.4（routes 目录静态服务）](https://bun.com/blog/bun-v1.4)
- [Routing / 静态 Response](https://bun.com/docs/runtime/http/routing)
- [reusePort 集群](https://bun.com/docs/guides/http/cluster)
- [Hashing（Bun.hash）](https://bun.com/docs/runtime/hashing)
- [Bun.gc](https://bun.com/reference/bun/gc)
- [无内建压缩 #2726](https://github.com/oven-sh/bun/issues/2726)

**UnoCSS**

- [@unocss/preset-wind（deprecated → preset-wind3）](https://www.npmjs.com/package/@unocss/preset-wind)

---

## 8. 附：复现方式（摘要）

1. **真实模板基线**：`bun test/integration.ts`；或循环调用 `renderPackage`（无 cache），每 10 次打印 `process.memoryUsage().rss`。
2. **resvg 内存**：循环 `new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng()`，每 10 次打印 RSS；用 `Bun.gc(true)` 验证是否回收。
3. **字体子集**：`subsetFont(fontBuffer, chars, { targetFormat: 'truetype' })`，对比子集前后的 `new Resvg` 耗时。
4. **Satori 版本**：同一元素树分别用 `satori@0.29` / `0.64` 渲染 5 次取平均。
5. **Takumi**：`render(html, { width, height, fonts })`，对比 warm 耗时与 200 次 RSS。
