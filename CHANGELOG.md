# Changelog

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
