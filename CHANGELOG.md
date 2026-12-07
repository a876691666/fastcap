# Changelog

## v0.3.0 (2026-12-07)

### Changed

- **生产渲染器从 Satori + resvg 切换为 Takumi（Rust native）**：
  - `pipeline.ts`：Vue SSR + unocss → HTML → Takumi → PNG/SVG；
  - 图表从“resvg 光栅化 PNG”改为 **SVG data URI 直接注入**，由 Takumi 矢量绘制；
  - 自动高度由 Takumi 原生内容高度决定，删除 20000px 画布 + crop hack；
  - 新增 `src/render/takumi.ts`、`src/render/svg-size.ts`（不加载 resvg）；
  - `options.height = 0`（auto）现在可正确覆盖 manifest；
  - 常见系统字体栈（Arial / PingFang / Microsoft YaHei）映射到 Noto，避免 Takumi warning。
- `satori` / `@resvg/resvg-js` 移入 devDependencies，只保留给 smoke/旧接口测试；生产镜像不安装。
- Docker 生产安装加 `--frozen-lockfile`。

### Performance

- 真实模板（eve-mission-rust 5 个）生产 p50：
  - `ojita-depth`：2208ms → **36ms**
  - `lp-histogram`：1486ms → **29ms**
  - `lp-histogram-panel`：1260ms → **54ms**
  - `dump-table`：369ms → **125ms**
  - `0adb4320`：41ms → **18ms**
- 效果：生产输出与 bench Takumi 适配器尺寸/像素完全一致（meanAbs 0）。
- 迁移前 Satori+resvg 的 stage 拆解与历史基准保留在 `bench/RESULTS-stages.md` / v0.2.3。

### Tests

- 按平台 golden 基线（darwin/linux）更新为 Takumi 输出；
- 真实模板功能/视觉回归、benchmark 全部通过；
- Linux 容器（glibc）与 Alpine（musl）生产安装 + 渲染验证通过。

### Known

- Takumi native panic 会 abort 进程，当前仍在主进程调用；生产建议后续加子进程/Worker 隔离。
- Vue 模板相对 Satori 有少量行高/字体度量差异（0.2–5.3% 高度），已固化进 golden。
- 图表模板的 `options.format/width/height` 仍未完全生效（继承旧行为），后续单独修。

## v0.2.3 (2026-12-07)

### 测试 / 基准 / 文档

- 新增 5 个真实模板（eve-mission-rust `render-templates/`）的功能回归：
  `0adb4320`、`ojita-depth`、`lp-histogram`、`lp-histogram-panel`、`dump-table`。
- 覆盖空数据、长文本、极端数值、缺字段、多行/多档、auto-height、SVG 输出、缓存、stages、`<Chart>` 引用等场景。
- 新增按平台的视觉基线 + 像素回归测试：`test/golden/real-templates/<platform>/`（darwin/linux），
  `bun run update-goldens` 更新，`bun test/golden.ts` 校验（尺寸一致、差异 ≤0.2%）。
- 新增真实模板 benchmark：当前管线 vs Takumi，含 cold/warm/RSS 与效果对比（尺寸/meanAbs/差异像素）；
  `cd bench && bun real-templates.ts`，结果见 `bench/RESULTS-real-templates.md`。
- 新增 stage 性能占比拆解：`cd bench && bun profile-stages.ts`，结果见 `bench/RESULTS-stages.md`。
- 新增小图/合成场景 benchmark、字体子集验证与对比图生成工具。
- 新增文档：`07-performance-research`、`08-memory-management`、`09-font-loading`。

> 本版本不修改生产渲染逻辑；仅新增测试、基准与文档。
