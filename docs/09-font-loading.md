# 09 · 字体加载优化方案（按需加载 + 运行时子集化）

> 关联：[07-performance-research.md](07-performance-research.md)、[08-memory-management.md](08-memory-management.md)、[bench/RESULTS.md](../bench/RESULTS.md)  
> 结论先行：字体是**必然要用的**，但“每次都把 4 个完整字体（17MB）交给 resvg”不是必然的。通过 **按需选择字体 + 按字符子集化 + 缓存**，可把图表侧 resvg 的字体构建成本从 **~240ms 降到 ~5ms**，首次子集化约 **50–100ms**，之后 0ms。
>
> **更新（v0.3.0）**：生产已切换到 Takumi，字体由 Takumi 进程级缓存；本文的 resvg 子集化方案保留给旧管线/回滚参考。

---

## 1. 现状与成本

### 1.1 当前行为

- `fonts.ts` 默认加载 `fonts/` 下所有字体（当前 4 个：Noto Sans Regular/Bold + Noto Sans SC Regular/Bold，共 ~17MB）。
- Satori 每次渲染都传入全部字体；解析结果按 `ArrayBuffer` 缓存在 satori 内部 WeakMap，首次解析后复用。
- 图表 SVG（d3 生成）交给 resvg 光栅化时，`fontFiles` 传全部 4 个字体；resvg **每个 `new Resvg` 都新建 fontdb 并解析字体**，文本渲染还会反复访问字体（[resvg-js #367](https://github.com/thx/resvg-js/issues/367)）。
- 最终整页 PNG 由 satori 输出（默认 `embedFont: true`，文字已是 `<path>`），理论上不需要字体；但当前仍把全部字体传给 resvg。

### 1.2 实测成本

| 场景 | 耗时 |
|---|---:|
| 图表 resvg（18 个中文标签，1104×400 的 dpr=2 → 2208×800） | 构造 **220–247ms** + render/PNG **83ms** |
| 同上，子集字体（18 字符，11KB） | 构造 **3–5ms** + render/PNG **83ms** |
| 子集化本身（7.9MB → 11KB，18 字符） | **49–108ms**（首次；harfbuzz WASM；benchmark 实测 102–108ms） |
| 同一子集再次使用 | **0ms**（缓存命中） |
| 20 个 Latin 标签 | ~29ms（800×600） |
| 纯 Latin 图表构造（NotoSans 607KB） | ~15ms |
| dpr=1（1104×400）render/PNG | ~20ms |
| Satori 首次加载 1 / 2 / 4 个字体 | 160 / 249 / 266ms |
| Satori 首次后 RSS（1 / 4 个字体） | 142 / 197MB |

> 结论：resvg 的耗时主要由 **字体库构建**（CJK OTF 解析）和 **画布像素量** 决定；文本数量会让逐 `<text>` 成本线性增长。

---

## 2. 目标

1. **按需**：只加载/传递当前渲染实际使用的字体族、字重、字形。
2. **子集化**：resvg 图表只拿到“当前图表文本所需字符”的字体子集，避免解析整个 8MB CJK 字体。
3. **可缓存**：相同字体 + 相同字符集只子集化一次；重启后仍可复用磁盘缓存。
4. **正确性**：子集不能改变最终像素（同一字体、同一字符）；缺失字符要回退完整字体，不能静默丢字。
5. **可观测**：暴露字体选择、子集命中率、子集耗时、子集字节数、回退次数。
6. **可灰度**：通过环境变量开关，先观察再全量。

---

## 3. 总体设计

```
                ┌──────────────────────┐
请求 HTML/CSS ──▶│ 1. 字体需求收集       │──▶ FontRequirement[]
图表 SVG ───────▶│  (family/weight/style)│
                └──────────┬───────────┘
                           ▼
                ┌──────────────────────┐
                │ 2. FontRegistry 选择  │──▶ SelectedFace[]
                │  (别名/回退/脚本检测) │
                └──────────┬───────────┘
                           ▼
        ┌──────────────────┴──────────────────┐
        ▼                                     ▼
┌───────────────┐                     ┌────────────────────┐
│ 3a. Satori    │                     │ 3b. resvg 图表      │
│ 只传选中字体   │                     │ 4. SubsetCache      │
│ (ArrayBuffer) │                     │  (charset → 子集)   │
└───────┬───────┘                     └─────────┬──────────┘
        ▼                                       ▼
   satori → SVG（文字转 path）              resvg(子集字体) → PNG
        ▼                                       ▼
   最终 resvg/sharp（无需字体）  ◀──────────────┘
```

核心原则：

- **Satori 侧**：字体解析一次后进程内复用，重点是“别传用不到的字体”（冷启动/RSS）。
- **resvg 侧**：每次构造都要付字体解析成本，重点是“只给最小子集”。
- **最终 PNG 侧**：Satori 已把文字转 path，不需要字体；不要传字体（避免误触发懒加载/额外状态）。

---

## 4. FontRegistry：启动时建立字体目录索引

### 4.1 元数据

扫描 `RENDER_FONTS_DIR`（默认 `fonts/`），为每个文件建立：

```ts
interface FontFace {
  id: string;              // 稳定标识：family+weight+style+path hash
  family: string;          // 从文件名/字体元数据解析
  weight: number;          // 100..900
  style: 'normal' | 'italic';
  path: string;
  format: 'ttf' | 'otf' | 'ttc' | 'woff2';
  bytes: number;
  mtimeMs: number;
  hash: string;            // 内容/大小+mtime 指纹，用于缓存 key
  buffer?: ArrayBuffer;    // 懒加载，Satori 用
}
```

- `family` 解析沿用现有 `parseFontFile` 的别名表，并补充从字体 `name` 表读取（可选，避免文件名不规范）。
- 同一 family/weight/style 多文件时，按“显式 manifest > 目录默认”优先级去重。
- 启动时计算 `fontSignature = hash(所有 face 的 id+size+mtime)`，用于：
  - 渲染结果缓存 key（字体变更自动失效）；
  - 子集缓存目录版本（避免旧子集残留）。

### 4.2 懒加载

- Registry 只存元数据；`buffer` 在首次被选中时读取，并按 `path` 缓存（现有 `fontCache` 可复用）。
- Satori 的 WeakMap 依赖 **同一个 ArrayBuffer 实例**；因此必须缓存 buffer，不能每次 `Bun.file().arrayBuffer()`。

### 4.3 变更检测

- 每次渲染前比较目录 `mtime`；变化时重建 registry（开发/热更新场景）。
- 生产环境可选 `fs.watch`；重建时清空子集缓存（按 fontSignature）。

---

## 5. 字体需求收集与选择

### 5.1 从 HTML/CSS 收集

在 `inlineUnocssStyles` 之后、`rootToSatori` 之前，遍历 HTML 元素：

- 读取 `style` 中的 `font-family`、`font-weight`、`font-style`、`font` 简写；
- 读取 `class` 对应的 unocss 声明（已内联，直接看 style 即可）；
- 未显式声明的元素继承父级；根节点无声明时使用默认字体栈。

产出：

```ts
interface FontRequirement {
  families: string[];       // CSS 栈，按优先级
  weight: number;           // 默认 400
  style: 'normal' | 'italic';
  text: string;             // 该元素下的文本（用于脚本检测/子集）
}
```

> 简化实现：先收集“所有出现过的 family/weight/style 组合”，不做逐元素精确匹配；对渲染结果无影响，只是可能多选一两个 face。

### 5.2 从图表 SVG 收集

d3 生成的 SVG 文本可能在：

- `<text font-family="..." font-weight="...">`
- `<tspan ...>`
- 父级 `<g style="font-family:...">`
- `<style>` 中的 class（较少见）

实现：

1. 用轻量 XML/正则提取所有 `<text>`/`<tspan>` 的文本与继承的字体属性；
2. 产出 `FontRequirement[]` + `charset`；
3. 若无法解析字体属性，**回退为“全部字体”**（安全优先），并记录 `font_fallback_total`。

### 5.3 选择算法

```ts
function selectFaces(registry: FontRegistry, reqs: FontRequirement[]): FontFace[] {
  const selected = new Map<string, FontFace>();
  for (const req of reqs) {
    const face = registry.resolve(req.families, req.weight, req.style);
    if (face) selected.set(face.id, face);
    else {
      // 回退：同 family 最近字重；再回退默认 sans
      const fallback = registry.fallback(req);
      if (fallback) selected.set(fallback.id, fallback);
      metrics.fontFallback.inc();
    }
  }
  return [...selected.values()];
}
```

### 5.4 脚本检测（跳过不需要的 CJK）

```ts
const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
const needsCjk = CJK.test(allText);
```

- 纯 Latin/数字/符号：**不加载 CJK 字体**（图表 resvg 构造从 ~240ms → ~15ms）。
- 含 CJK：加载 CJK 字体，并对图表文本做子集化。
- 混排：CJK 字体通常覆盖 Latin，可只传 CJK；若模板显式指定 `Noto Sans`，按需求保留。

> 注意：Satori 的 fallback 是“按传入字体顺序”，跳过 CJK 后若文本实际含 CJK 会丢字；因此脚本检测必须基于**最终 HTML + 图表 SVG 的全部文本**，而不是模板静态分析。

---

## 6. Satori 侧优化

1. **只传选中字体**：`loadFonts(manifest, pkgRoot, selectedFaces)`。
   - 冷启动：4 字体 266ms / 197MB → 1 个 CJK 160ms / 142MB。
   - 对纯 Latin 模板，只传 Latin 字重（~15ms 解析）。
2. **复用 ArrayBuffer**：`fontCache` 已有；确保 `LoadedFont[]` 不复制数据。
3. **预加载**：启动时用默认字体栈跑一次 warmup，避免首个业务请求承担 160–266ms。
4. **WOFF2（可选）**：Satori 0.55+ 支持 WOFF2，体积更小；但 resvg 原生 fontdb 不支持 WOFF2，因此图表仍需 TTF/OTF。可维护“Satori 用 WOFF2 + resvg 用 OTF”的双份，或暂时不启用。
5. **不要在最终 resvg 传字体**：Satori 默认 `embedFont: true`，最终 SVG 无 `<text>`；传字体只会增加不必要状态。

---

## 7. resvg 侧优化：运行时子集化（核心）

### 7.1 流程

```
图表 SVG
  → 提取 <text>/<tspan> 文本 + 字体属性
  → 解析出需要的 FontFace（family/weight/style）
  → 对每个 face：charset = 该 face 覆盖的字符集合
  → SubsetCache.get(face, charset)
       ├─ 命中：返回子集文件路径
       └─ 未命中：subset-font(face.buffer, charset) → 写临时/缓存文件 → 返回
  → new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: subsetPaths } })
  → render().asPng()
```

### 7.2 字符集提取

- 只取 `<text>`/`<tspan>` 的文本内容（去掉标签、HTML entity 解码）。
- 去重、排序（保证 cache key 稳定）。
- 保留空白字符（空格/制表）与标点；子集化工具默认保留基本字符。
- 使用 `Intl.Segmenter('zh', { granularity: 'grapheme' })` 按字形簇收集，避免把组合字符拆开。

### 7.3 子集化工具

- 推荐 `subset-font`（harfbuzzjs WASM）：
  ```ts
  const subset = await subsetFont(fontBuffer, charset, { targetFormat: 'truetype' });
  ```
  - 实测 7.9MB → 11KB（18 字符），**49–108ms**（benchmark 102–108ms）；
  - 保留字体 family/weight/style 元数据；
  - `targetFormat: 'truetype'` 会把 CFF 转 glyf；如需保持 CFF，可用 `'sfnt'`（需验证 resvg 兼容）。
- 备选：`fontkit` + `hb-subset`，可缓存解析后的 font 对象，降低重复子集化成本；或直接调用 `harfbuzzjs` 的 `subset` API。
- 失败处理：子集化异常/空输出 → **回退完整字体**，记录告警；绝不返回缺字图。

### 7.4 子集缓存

**两级缓存**

1. **内存 LRU**（`Map` + 双向链表或简单数组）：
   - 默认 256 条 / 64MB；
   - 命中直接返回路径；
   - key：`fontHash + '\0' + charset`（charset 排序后）。
2. **磁盘缓存**（可选持久化）：
   - 目录：`RENDER_SUBSET_DIR`，默认 `.render-cache/subsets/`；
   - 文件名：`<sha256(key)>.ttf`；
   - 启动时扫描索引，按 mtime 淘汰；
   - 原子写：`<file>.tmp` → `rename`；
   - 单飞：同一 key 的并发请求只子集化一次（Promise map）。

**失效**

- fontSignature（字体文件 size+mtime/hash）变化 → 子集目录按版本隔离（如 `subsets/<fontSignature>/`），旧目录异步清理。
- 字符集变化 → 新 key，旧条目自然淘汰。

**安全**

- 子集目录固定，不接受用户路径；
- 临时文件名使用 hash，不拼接原始 family/文件名；
- 限制单文件大小（如 32MB）与总缓存（如 512MB）。

### 7.5 与 dpr 的关系

- 子集化解决“字体解析”成本；**像素渲染成本仍与画布面积成正比**。
- 如果最终输出是 1x，图表 dpr=1 可把 render/PNG 从 ~83ms 降到 ~20ms（1104×400）。
- 建议：
  - 默认 `dpr=2` 保持清晰度；
  - 对性能敏感、非 Retina 的调用方暴露 `dpr=1`；
  - 不要让 `dpr` 影响最终整页 PNG 尺寸（当前语义正确：只影响图表位图）。

### 7.6 并行

- `svgToPng` 改为 `renderAsync`，多个图表槽位 `Promise.all`（带并发上限）。
- 实测 4 个并发：1194ms → 731ms（16 核，受线程池限制）。
- 注意：子集化本身也是 CPU；建议在 Worker 池内做，或限制并发（`p-limit`）。

---

## 8. 正确性边界

| 场景 | 处理 |
|---|---|
| 图表文本含 CJK | 子集包含所有字符；resvg 使用子集 |
| 图表文本纯 Latin | 跳过 CJK 字体；用 Latin 字体（可不子集，607KB 解析 ~15ms） |
| 文本含 emoji | resvg/字体不支持彩色 emoji；保持现状（或后续用图片替换） |
| 文本含组合字符 | 按 grapheme 收集，避免拆开 |
| 字体缺字 | 子集化后仍缺字 → resvg 回退其他字体；若都缺，记录 `missing_glyph`，必要时回退完整字体 |
| 粗体/斜体 | 按 `font-weight/style` 选择 face；子集化保留元数据；缺 face 时回退同 family 最近字重 |
| `font-family` 为 CSS 栈 | 取第一个 Registry 中存在的 family；没有则默认 |
| 字体文件变更 | fontSignature 变化 → 清空子集缓存/结果缓存 key |
| 子集化失败 | 回退完整字体，记录错误，不影响输出 |

**像素一致性验证**：同一字体、同一字符集下，子集字体与原字体的渲染结果应完全一致（glyph 轮廓不变）。上线前用 golden-image 对比 `subset` vs `full`，要求像素差 = 0（或仅抗锯齿级别差异）。

---

## 9. 代码骨架

```ts
// font-registry.ts
export class FontRegistry {
  private faces: FontFace[] = [];
  private buffers = new Map<string, ArrayBuffer>();
  signature = '';

  async scan(dir: string): Promise<void> {
    const entries = readdirSync(dir).filter((f) => FONT_EXT.test(f));
    this.faces = entries.map((name) => {
      const path = join(dir, name);
      const st = statSync(path);
      const meta = parseFontFile(path);
      return {
        id: `${meta.family}|${meta.weight}|${meta.style}|${st.size}|${st.mtimeMs}`,
        family: meta.family,
        weight: meta.weight,
        style: meta.style,
        path,
        format: extname(name).slice(1) as FontFace['format'],
        bytes: st.size,
        mtimeMs: st.mtimeMs,
        hash: hashFileMeta(st),
      };
    });
    this.signature = hashFaces(this.faces);
  }

  resolve(families: string[], weight: number, style: string): FontFace | undefined {
    for (const family of families) {
      const exact = this.faces.find((f) => f.family === family && f.weight === weight && f.style === style);
      if (exact) return exact;
      const nearest = this.faces
        .filter((f) => f.family === family && f.style === style)
        .sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))[0];
      if (nearest) return nearest;
    }
    return undefined;
  }

  buffer(face: FontFace): ArrayBuffer {
    let b = this.buffers.get(face.path);
    if (!b) {
      const buf = readFileSync(face.path);
      b = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      this.buffers.set(face.path, b);
    }
    return b;
  }
}
```

```ts
// subset-cache.ts
export class SubsetCache {
  private memory = new Map<string, string>();
  private inflight = new Map<string, Promise<string>>();

  async get(face: FontFace, charset: string): Promise<string> {
    const key = createHash('sha256').update(`${face.hash}\0${[...charset].sort().join('')}`).digest('hex');
    const hit = this.memory.get(key);
    if (hit && existsSync(hit)) return hit;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.build(key, face, charset).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async build(key: string, face: FontFace, charset: string): Promise<string> {
    const dir = join(SUBSET_DIR, this.signature);
    mkdirSync(dir, { recursive: true });
    const out = join(dir, `${key}.ttf`);
    if (existsSync(out)) { this.memory.set(key, out); return out; }
    const subset = await subsetFont(this.registry.buffer(face), charset, { targetFormat: 'truetype' });
    const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, subset);
    renameSync(tmp, out);
    this.memory.set(key, out);
    this.evictIfNeeded();
    return out;
  }
}
```

```ts
// chart raster
const faces = selectFaces(registry, chartRequirements);
const paths: string[] = [];
for (const face of faces) {
  const chars = charsetForFace(chartText, face); // 按脚本/覆盖筛选
  paths.push(chars ? await subsetCache.get(face, chars) : face.path);
}
const png = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: paths } }).render().asPng();
```

---

## 10. 预期收益

以 benchmark 的 chart 场景（1200×630，18 个中文标签，图表 dpr=2）为例：

| 方案 | 图表字体构建 | render/PNG | 图表总耗时 | 整页 p50 |
|---|---:|---:|---:|---:|
| 当前（4 个完整字体） | ~220–247ms | 83ms | ~310–330ms | **458–481ms** |
| 仅按需（Latin/无 CJK） | ~15ms | 83ms | ~100ms | ~250ms |
| 子集化（首次） | 49–108ms 子集 + 3–5ms | 83ms | ~135–195ms | **226ms（resvg）/ 188ms（sharp）** |
| 子集化（缓存命中） | 0ms + 3–5ms | 83ms | ~88ms | ~190–226ms |
| 子集化 + dpr=1 | 0ms + 3–5ms | ~20ms | ~25ms | ~140ms |
| Takumi（参考） | 内建字体缓存/子集 | — | — | **~15ms** |

> 数据来自 [bench/RESULTS.md](../bench/RESULTS.md) 与本地微基准；不同机器/字体/画布会有差异。

**真实模板补充**（eve-mission-rust 的 `ojita-depth` / `lp-histogram` / `lp-histogram-panel`，文本量远大于合成场景）：

| 模板 | 当前 p50 | Takumi p50 | 说明 |
|---|---:|---:|---|
| `ojita-depth` | 2.1–2.2s | 28–31ms | 盘口多行文本，resvg 逐 `<text>` 访问 CJK 字体 |
| `lp-histogram` | 1.46–1.49s | 23–26ms | 13 区间 × 4 列文字 |
| `lp-histogram-panel` | 1.26–1.52s | 20–29ms | Vue 面板 + 内嵌 chart |

这说明真实业务图的文本量会把“逐 `<text>` 成本”放大到秒级；字体子集化 + 按需字体是收益最高的优化。

**仅图表光栅化**（不含 d3/Satori，同一台机器）：

| 路径 | `ojita-depth` | `lp-histogram` |
|---|---:|---:|
| 全量字体 | 1753ms | 1168ms |
| 子集字体（暖缓存） | **81ms** | **68ms** |
| 首次子集化 | 60ms | 18ms |

即只做字体子集化，就能把当前 chart 模板从秒级降到百毫秒级；详见 [bench/RESULTS-real-templates.md](../bench/RESULTS-real-templates.md)。

---

## 11. 实施与灰度

**Step 1（低风险）**：FontRegistry + 按需选择 + 脚本检测（纯 Latin 跳过 CJK）。不改输出，只减少加载。
**Step 2（可开关）**：SubsetCache + resvg 子集化，`RENDER_FONT_SUBSET=1` 开启；先对图表模板灰度。
**Step 3**：加缓存/监控；对比 golden-image（subset vs full 像素一致）。
**Step 4**：默认开启；观察 `subset_hit_ratio`、`subset_ms`、`missing_glyph_total`。
**Step 5（可选）**：`dpr=1` 调用方选项；`renderAsync` 并行；最终 PNG 换 sharp/Takumi。

**配置**

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `RENDER_FONT_SUBSET` | `1` | 是否启用图表字体子集化 |
| `RENDER_SUBSET_DIR` | `.render-cache/subsets` | 子集磁盘缓存目录 |
| `RENDER_SUBSET_MAX_ENTRIES` | `256` | 内存 LRU 条数 |
| `RENDER_SUBSET_MAX_BYTES` | `512MB` | 磁盘缓存上限 |
| `RENDER_FONT_SUBSET_MIN_CHARS` | `1` | 少于该字符数不子集化（避免小图开销） |
| `RENDER_FONT_SIGNATURE` | 自动 | 可选覆盖，用于强制失效 |

---

## 12. 测试清单

- [ ] 纯 Latin 图表：不加载 CJK 字体，输出与当前一致。
- [ ] 中文图表：子集 vs 完整字体，像素差为 0（golden-image）。
- [ ] 混排（中英数字符号）：子集包含全部字符。
- [ ] 粗体/斜体：选择正确 face；子集保留元数据。
- [ ] 新字符出现：key 变化，重新子集化；不出现缺字。
- [ ] 字体文件变更：fontSignature 变化，缓存失效。
- [ ] 子集化失败：回退完整字体，记录告警，输出正常。
- [ ] 并发同 charset：单飞，只子集化一次。
- [ ] 缓存淘汰：超过条数/字节后最旧条目被清理。
- [ ] 性能：chart 场景 p50 从 ~458–481ms 降到 ≤250ms（启用子集化），RSS 不增加。

---

## 13. 结论

- 字体优化的关键是**分离两条路径**：
  - Satori：按需加载（减少冷启动/RSS），字体解析一次后复用；
  - resvg：按字符子集化（避免每次构造解析 8MB CJK 字体），并用内存/磁盘缓存摊薄子集化成本。
- 子集化是“必然引用字体”前提下最有效的优化：**首次 ~50–100ms，之后 0ms；图表字体构建从 ~240ms 降到 ~5ms**。
- 配合 `dpr=1`、`renderAsync` 并行、Satori 升级，chart 场景可从 ~458–481ms 降到 ~140ms；若采用 Takumi，可到 ~14ms。
- 正确性优先：任何子集化失败/缺字都必须回退完整字体，不能牺牲输出。
