# 真实模板视觉基线（golden）

`<platform>/<template>.png` 是 5 个真实模板（来自 eve-mission-rust `render-templates/`）的当前管线输出，
用于 `bun test/golden.ts` 做像素级视觉回归。

## 为什么按平台分目录

不同 OS 的字体 rasterization/抗锯齿会有差异，例如 macOS 与 Linux 的 `0adb4320` 约差 5.4% 像素；
`ojita-depth` / `lp-histogram` / `lp-histogram-panel` / `dump-table` 在两边完全一致。
按平台存基线可以避免 CI（Linux）与本地（macOS）互相误报。

## 更新基线

```bash
# 当前平台
bun run update-goldens

# 指定平台（例如在 Linux 容器里）
GOLDEN_PLATFORM=linux bun scripts/update-goldens.ts
```

- 基线数据来自 `test/fixtures/real-templates/` 的 `data.json`。
- 当前平台没有基线时，`test/golden.ts` 会打印 `SKIP` 并以 0 退出；CI 平台（Linux）已有基线。
- 允许差异：尺寸必须一致，pixelmatch 差异像素 ≤ 0.2%。
