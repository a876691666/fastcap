# 08 · 内存管理方案（resvg 原生缓冲 / 渲染池）

> 关联：[07-performance-research.md](07-performance-research.md)、[09-font-loading.md](09-font-loading.md)、[bench/RESULTS.md](../bench/RESULTS.md)  
> 结论先行：**当前 resvg 路径的 RSS 会随渲染次数线性增长，必须在“池化 + 回收”或“替换渲染器”之间做选择。** 本文给出可直接落地的池化方案、容量公式、配置、监控与验收标准。
>
> **更新（v0.3.0）**：生产已切换到 Takumi，resvg 泄漏不再影响生产；本文保留作为旧管线/回滚参考。

---

## 1. 问题定义

### 1.1 现象（实测）

| 场景 | RSS 变化 | 说明 |
|---|---:|---|
| 真实模板（1200×630，chart dpr=2）连续 10 次 | `47 → 203MB` | 含首次字体解析；之后约 +7MB/次 |
| 100 × 1600×1200 简单 SVG | `29 → 1044MB` | 约 +10MB/张，与 RGBA 7.68MB 同量级 |
| 300 × 1080×284 | `29 → 746MB` | 约 +2.4MB/张 |
| 基准 chart 场景（21 次渲染） | 峰值 **+149 ~ +363MB** | 不同引擎/采样点不同，见 benchmark |
| 真实 `dump-table`（1360×1218，11 次渲染） | 峰值 **+276.7MB** | 详见 `bench/RESULTS-real-templates.md` |
| 同一进程 `Bun.gc(true)` / Node `global.gc()` | 不下降或仅小幅下降 | 不能作为解决方案 |

对应上游 issue：[resvg-js #421](https://github.com/thx/resvg-js/issues/421)（`render()` 输出图像未释放，issue 仍 open）。PR [#393](https://github.com/thx/resvg-js/pull/393) 尝试通过 `napi_adjust_external_memory` 让 GC 感知外部内存，但 2.6.2 稳定版与 2.7.0-alpha.2 实测均未解决；Bun 1.4.5 下同样复现。

### 1.2 根因模型

resvg 每次 `new Resvg(...)` + `render()` 都会在 native 侧分配：

- 解析 SVG 的 usvg 树；
- 字体库（fontdb）与字形缓存；
- 输出画布的 RGBA 像素缓冲（`width × height × 4`）。

其中像素缓冲在 JS 侧只由一个 `RenderedImage` 包装，**在 Bun/Node 的 GC 策略下不会及时触发 native 释放**；因此内存增长近似：

```
RSS_peak ≈ base + Σ (RGBA_bytes + overhead)
```

对本项目典型路径：

| 路径 | 像素面积 | RGBA |
|---|---:|---:|
| 图表 dpr=2（1104×400 → 2208×800） | 1.77MP | ~7.1MB |
| 最终 PNG（1200×630） | 0.76MP | ~3.0MB |
| 大画布（1600×1200） | 1.92MP | ~7.7MB |
| 大画布图表（1200×600 → 2400×1200） | 2.88MP | ~11.5MB |

所以一个 1200×630、带一个 dpr=2 图表的请求，**仅像素缓冲就 ~10MB**；加上 fontdb/usvg 等 native 开销，benchmark 实测约 **15–18MB/次**（`chart` 场景 21 次渲染峰值 +360MB）。100 次不同 data 的请求可达 1.5GB 级别。

### 1.3 为什么结果缓存不够

- 结果缓存只对**完全相同 data + 模板**的请求生效；
- 报表、图表、用户卡片等场景每次 data 都可能变化，命中率可能接近 0；
- 缓存本身也占磁盘/内存，不能替代内存治理。

---

## 2. 目标与约束

**目标**

1. 长跑 RSS 有上界（例如容器限制的 70%），不因渲染次数增长而 OOM。
2. 单次渲染 p95 不因池化明显退化（回收/冷启动可控）。
3. 支持多核并行（当前 satori + resvg 都是主线程同步 CPU 工作）。
4. 崩溃/超时可隔离，不拖垮 HTTP 主进程。
5. 对现有 API/模板无侵入，可灰度。

**约束**

- 不能修改 resvg-js 原生实现（除非 fork，成本高）。
- 不能依赖 `Bun.gc` 释放 native 内存。
- 模板渲染是 CPU 密集，Worker/进程数受内存限制（每份字体/运行时约 100–200MB）。
- 需要兼容现有 `renderPackage` / `renderTemplate` 调用与结果缓存。

---

## 3. 方案对比

| 方案 | 内存上界 | 多核 | 崩溃隔离 | 改造成本 | 适用阶段 |
|---|---|---|---|---|---|
| **A. 进程内 Worker 池 + 定期重建** | 有界（受每 Worker 峰值限制） | ✅（Worker 线程） | 部分（Worker 崩溃可重建；native panic 可能杀进程） | 低–中 | **短期止血（推荐先做）** |
| **B. 子进程池 + 定期重建** | 有界且可真正归还 OS | ✅ | 强（进程隔离） | 中 | 公开/不可信模板、需要强隔离 |
| **C. 替换渲染器（Takumi / sharp）** | 无同类泄漏（Takumi 实测稳定） | ✅（Takumi native 并行） | 取决于实现（Takumi 需子进程防 panic） | 中–高 | **中长期根治（推荐目标）** |
| **D. 仅把最终 PNG 换 sharp** | 减少一部分（图表 resvg 仍泄漏） | 有限 | 无 | 低 | 过渡补丁 |
| **E. `reusePort` 多进程 + 外部重启** | 每进程仍有泄漏，靠重启 | ✅ | 进程级 | 低 | 不推荐单独使用 |

### 3.1 关于 Worker / 子进程的关键事实

- Worker `terminate()` 后，RSS **不一定立刻归还 OS**；但**下一轮 Worker 不会继续叠加**，峰值由“单 Worker 处理的最大渲染次数”决定。
  - 实测：30 × 1600×1200/Worker → 241MB，terminate 后 ~239MB，后续各轮稳定；
  - 100 × 1600×1200/Worker → 768MB，terminate 后 ~766MB，后续复用该峰值。
- 子进程退出会**完全归还**其地址空间（OS 回收），因此子进程池的内存上界更干净。
- Worker 适合短期止血 + 多核；子进程适合强隔离/严格内存上界。
- 无论 A/B，**每 Worker/进程都会加载一份字体**（satori 1 个 CJK 约 142MB RSS；4 个字体约 197MB），池大小必须按内存预算设。

---

## 4. 推荐方案（分阶段）

### 阶段 1（本周）：Worker 池 + 回收（A）

**架构**

```
HTTP 主进程
  ├─ 结果缓存（磁盘 + 内存索引 + single-flight）
  ├─ 请求队列 / 信号量 / 超时
  └─ RenderPool (N 个 Worker)
        ├─ Worker #0: 字体预加载 → 渲染 → 计数/RSS 检查
        ├─ Worker #1: ...
        └─ 回收：达到 maxRenders 或 maxRss → drain → terminate → respawn
```

**为什么不一开始就用子进程**

- 现有 `src/render/execute.ts` 已经是 Worker 模型，扩展成“整条管线 Worker”改动小；
- Worker 启动比进程快，适合短时间止血；
- 先拿到 RSS 曲线与容量数据，再决定是否升级子进程。

**Worker 生命周期**

```
spawn → warmup(加载字体/预渲染一次) → idle
idle → busy（接收一个 render job）→ 完成后计数 + 采样 RSS
  ├─ renders < maxRenders 且 rss < maxRss → idle
  └─ 否则 → draining（不再接新任务）→ 等待 in-flight=0 → terminate → 重新 spawn
```

**关键规则**

1. **按次数回收**：`RENDER_WORKER_MAX_RENDERS`（默认 10–20）。这是最可靠的上界。
2. **按 RSS 回收**：Worker 内每次渲染后读 `process.memoryUsage().rss`，超过 `RENDER_WORKER_MAX_RSS_MB` 立即进入 draining。
3. **按年龄回收**：可选 `RENDER_WORKER_MAX_AGE_MS`（如 10min），防止长时间低负载下累积。
4. **失败回收**：Worker `onerror`/超时 → 标记坏 Worker → terminate → 新建；当前任务返回 422/503。
5. **优雅替换**：先 spawn 新 Worker 并 warmup，再 terminate 旧 Worker，避免池容量瞬时下降（内存允许时）。
6. **不等待 GC**：回收不依赖 `Bun.gc`。

**请求路径**

```
1. 计算 cache key（data+files+options+fontSignature）
2. 缓存命中 → 直接返回（不进入池）
3. single-flight：同 key 的并发请求合并
4. 队列（上限 RENDER_QUEUE_MAX）；超限返回 503 + Retry-After
5. 取空闲 Worker → postMessage({jobId, files, data, options})
6. Worker 执行 renderPackage → postMessage({jobId, png}, [pngBuffer])
7. 主进程写缓存、返回；更新 Worker 计数
8. 超时（RENDER_REQUEST_TIMEOUT_MS）→ terminate Worker → 503
```

**容量公式**

```
workerBudget = (containerLimit - mainBaseline - cacheOverhead) / poolSize
maxRendersPerWorker = floor((workerBudget - workerBaseRss) / bytesPerRender * safety)
bytesPerRender ≈ finalW*finalH*4 + chartW*dpr*chartH*dpr*4 + nativeOverhead
# 实测参考：1200×630 + dpr2 图表 ≈ 15–18MB；1600×1200 + 1200×600@dpr2 图表 ≈ 20–24MB
```

示例（`safety=0.6`，`workerBaseRss≈150MB`，按实测每渲染 18MB / 24MB 估算）：

| 容器 | 池大小 | 单 Worker 预算 | 1200×630 单次 ≈18MB | 1600×1200 单次 ≈24MB |
|---|---:|---:|---:|---:|
| 1GB | 2 | ~350MB | `(350-150)/18*0.6 ≈ 6` | `(350-150)/24*0.6 ≈ 5` |
| 2GB | 4 | ~400MB | `≈8` | `≈6` |
| 4GB | 6 | ~550MB | `≈13` | `≈10` |

> 建议初始保守值：`maxRenders=6`（1GB / 2 Worker），观察 RSS 曲线后再调大；内存更大的机器可按上表放大。

### 阶段 2（1–2 月）：替换渲染器（C）

- 用 Takumi 替换 satori + resvg：无同类像素缓冲泄漏，native 并行，进程级字体/glyph 缓存。
- 实测：1200×630 含图表 14.7ms，200 次 RSS 稳定 ~103MB（见 [bench/RESULTS.md](../bench/RESULTS.md)）。
- 仍需注意：Takumi native panic 会 abort 进程 → 将 Takumi 放在子进程/Worker 中隔离。

### 阶段 3（按需）：子进程池（B）

- 如果服务对外暴露、模板不可信、或需要严格归还内存，把 Worker 池替换为子进程池。
- 协议可用 NDJSON / length-prefixed binary；PNG 通过 stdout 或临时文件传递。
- `maxRenders` 可设得更小（如 5–10），因为进程退出会完全回收。
- 代价：spawn + 模块加载（约 50–150ms，需预热池）；需要处理进程崩溃/僵尸回收。

---

## 5. 配置建议

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `RENDER_POOL_SIZE` | `2` | Worker/子进程数量；按内存与 CPU 设 |
| `RENDER_WORKER_MAX_RENDERS` | `10` | 单 Worker 最大渲染次数（核心上界） |
| `RENDER_WORKER_MAX_RSS_MB` | `350` | 单 Worker RSS 阈值；超过则回收 |
| `RENDER_WORKER_MAX_AGE_MS` | `600000` | 单 Worker 最长寿命 |
| `RENDER_QUEUE_MAX` | `RENDER_POOL_SIZE * 2` | 队列上限；超过返回 503 |
| `RENDER_REQUEST_TIMEOUT_MS` | `15000` | 单请求总超时（含 satori/resvg） |
| `RENDER_WARMUP` | `1` | 启动时是否预渲染一次（加载字体/初始化 native） |
| `RENDER_RECYCLE_STRATEGY` | `renders` | `renders` / `rss` / `both` |
| `RENDER_ENGINE` | `legacy` | `legacy`（satori+resvg）/ `takumi` 灰度开关 |

> 现有 `RENDER_WORKERS`（render.js）可保留，但整条管线池化后应统一成一个池，避免两层池互相抢占。

---

## 6. 监控与告警

**进程级指标**

- `render_pool_workers{state}`：idle/busy/draining。
- `render_pool_worker_rss_mb{worker}`（Worker 上报）。
- `render_pool_recycles_total{reason=renders|rss|age|error}`。
- `render_queue_depth`、`render_queue_wait_ms`。
- `render_request_ms`（p50/p95/p99）、`render_timeout_total`。
- `render_cache_hit_ratio`、`render_cache_evictions_total`。
- `process_rss_mb`、`nodejs_external_memory_bytes`（若可用）。

**告警阈值（示例）**

- `process_rss_mb > 容器限制 * 0.8` 持续 2min。
- `render_queue_depth > 0.8 * max` 持续 1min。
- `render_timeout_total` 5min 内 > 1%。
- `render_pool_recycles_total` 速率异常升高（说明回收过频，需调大池/次数或换渲染器）。

**Soak 测试（CI/发布前）**

- 用 3 个代表模板、不同 data，连续渲染 200 次；
- 断言：RSS 峰值 < 容器限制的 70%；无超时/崩溃；p95 不超过基线的 1.2x；
- 记录 `renders/worker` 与 RSS 曲线，作为容量参数依据。

---

## 7. 参考实现（TypeScript 伪代码）

```ts
// render-pool.ts
interface Job {
  id: number;
  files: Record<string, string>;
  data: unknown;
  options?: unknown;
  resolve: (png: Buffer) => void;
  reject: (err: Error) => void;
}

interface WorkerSlot {
  worker: Worker;
  state: 'idle' | 'busy' | 'draining';
  renders: number;
  rssMb: number;
  current?: Job;
  timer?: ReturnType<typeof setTimeout>;
}

const queue: Job[] = [];
const slots: WorkerSlot[] = [];

function spawnSlot(): WorkerSlot {
  const worker = new Worker(new URL('./render.worker.ts', import.meta.url));
  const slot: WorkerSlot = { worker, state: 'idle', renders: 0, rssMb: 0 };
  worker.onmessage = (e) => onWorkerMessage(slot, e.data);
  worker.onerror = (e) => onWorkerError(slot, e);
  worker.postMessage({ type: 'warmup' }); // 预加载字体
  return slot;
}

function dispatch() {
  while (queue.length > 0) {
    const slot = slots.find((s) => s.state === 'idle');
    if (!slot) return;
    const job = queue.shift()!;
    slot.state = 'busy';
    slot.current = job;
    slot.timer = setTimeout(() => {
      // 总超时：杀掉 Worker（satori/resvg 无法从外部中断）
      recycle(slot, 'timeout');
      job.reject(new Error('render timeout'));
    }, REQUEST_TIMEOUT_MS);
    slot.worker.postMessage({ type: 'render', id: job.id, files: job.files, data: job.data });
  }
}

function onWorkerMessage(slot: WorkerSlot, msg: any) {
  if (msg.type !== 'result') return;
  const job = slot.current;
  if (!job) return;
  clearTimeout(slot.timer);
  slot.current = undefined;
  slot.state = 'idle';
  slot.renders++;
  slot.rssMb = msg.rssMb;

  if (msg.error) job.reject(new Error(msg.error));
  else job.resolve(Buffer.from(msg.png));

  const shouldRecycle =
    slot.renders >= MAX_RENDERS ||
    slot.rssMb >= MAX_RSS_MB;
  if (shouldRecycle) recycle(slot, 'limit');
  else dispatch();
}

function recycle(slot: WorkerSlot, reason: string) {
  slot.state = 'draining';
  slot.worker.terminate();
  slots.splice(slots.indexOf(slot), 1);
  // 先补一个新 Worker，再处理队列
  slots.push(spawnSlot());
  dispatch();
}

export async function renderInPool(files: Record<string, string>, data: unknown) {
  return new Promise<Buffer>((resolve, reject) => {
    if (queue.length >= QUEUE_MAX) return reject(new Error('queue full'));
    queue.push({ id: nextId++, files, data, resolve, reject });
    dispatch();
  });
}
```

```ts
// render.worker.ts
self.onmessage = async (e) => {
  if (e.data.type === 'warmup') {
    await renderPackage(warmupReq, env); // 预加载字体/Satori
    return;
  }
  try {
    const result = await renderPackage({ files: e.data.files, data: e.data.data }, env);
    const png = result.buffer;
    postMessage(
      { type: 'result', id: e.data.id, png, rssMb: process.memoryUsage().rss / 1048576 },
      [png.buffer], // Transferable，避免复制
    );
  } catch (err) {
    postMessage({ type: 'result', id: e.data.id, error: String(err) });
  }
};
```

> 注意：Worker 内 `renderPackage` 使用无缓存模式；缓存由主进程统一处理，避免重复占内存。

---

## 8. 子进程池（B）的补充设计

- 每个子进程启动后先执行一次 warmup（加载字体、初始化 native），再进入 `ready`。
- 主进程通过 `Bun.spawn` 的 stdin/stdout 通信：
  - 请求：JSON header + 文件内容（或先写临时目录，传路径）；
  - 响应：`{ ok, contentType, length }` + PNG 二进制。
- 子进程 `maxRenders` 设为 5–10；达到后 `process.exit(0)`，主进程补充新进程。
- 崩溃：`proc.exited` 非 0 → 当前任务失败/重试（幂等渲染可重试一次）→ 补充进程。
- 内存：子进程退出即归还；主进程不积累。
- 代价：每次 spawn + 字体加载 ~100–200ms；池预热后仅回收时发生。

---

## 9. 验收清单

- [ ] 200 次不同 data 渲染，RSS 峰值 < 容器限制 70%，无 OOM。
- [ ] `maxRenders` 前后 p50/p95 无显著恶化（冷启动被池掩盖）。
- [ ] Worker/进程崩溃、超时、队列满均有明确 HTTP 错误码与日志。
- [ ] 回收期间服务不中断（先补后杀，或池容量 ≥2）。
- [ ] 缓存命中路径不进入池（延迟 < 5ms）。
- [ ] 指标暴露：RSS、池状态、回收次数、队列深度、p95、缓存命中率。
- [ ] 与 [bench/RESULTS.md](../bench/RESULTS.md) 的基线对比，回归不超过 20%。

---

## 10. 结论

- **短期**：Worker 池 + `maxRenders`/RSS 双阈值回收，是改动最小、当天可止血的方案；内存上界由“单 Worker 最大渲染次数”决定。
- **中期**：若需要真正归还内存/强隔离，升级子进程池。
- **长期**：用 Takumi 替换 satori+resvg，从根上消除 resvg 像素缓冲问题，同时获得 ~10–30x 渲染速度与原生并行。
- **无论选哪条**：先加 RSS 监控与 soak 测试；没有度量就不要调池大小。
