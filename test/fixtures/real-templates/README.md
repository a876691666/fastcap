# 真实 render-templates fixtures

来源：`eve-mission-rust` 仓库 `render-templates/`，对应 commit `72c7844`
（`feat(qq): ojita 直接出最高匹配度深度图 + 启动覆盖 fastcap 模板`）。

复制用途：fastcap 的回归测试/benchmark 使用真实线上模板，而不是只测玩具模板。

| id | 类型 | fastcap 用法 |
|---|---|---|
| `0adb4320` | vue + entry | `/m` 任务列表图片 |
| `ojita-depth` | chart（d3） | `ojita` 盘口深度图 |
| `lp-histogram` | chart（d3） | `/lpd` 直方图 |
| `lp-histogram-panel` | vue + `<Chart id="lp-histogram">` | `/lpd` 主面板 |
| `dump-table` | vue | `/lpdl` 砸单比例表 |

## 同步

这些文件是**手动复制**的测试快照，不会在 CI 里自动从另一个仓库拉取。上游模板变化时：

```bash
SRC=/path/to/eve-mission-rust/eve-mission-rust/render-templates
for id in 0adb4320 ojita-depth lp-histogram lp-histogram-panel dump-table; do
  mkdir -p test/fixtures/real-templates/$id
  for f in manifest.json data.json template.vue render.js; do
    [ -f "$SRC/$id/$f" ] && cp "$SRC/$id/$f" test/fixtures/real-templates/$id/$f
  done
done
```

只复制渲染所需文件；预览图/README 不进入 fixtures。
