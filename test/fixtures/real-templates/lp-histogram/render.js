import * as d3 from 'd3';

// chart 模板：砸单区间分布（累计）—— d3 蝶形直方图。
//
//   左半：累计 LP 消耗（蓝，左对齐）
//   中间：比例区间（居中）+ 累计 LP（区间左侧）+ 累计净利润 + 真实比例（净利润÷LP）
//   右半：累计净利润（绿=正 / 红=负，正负各自独立刻度，右对齐）
//   可选右列（acq>0）：利润率条（黄=正 / 红=负）+ 百分比文字
//
// 参考实现：tiny-market/frontend/src/views/LpView.vue drawHisto()，后端聚合见
// internal/lp/bucket.go Histogram()（/lp/histogram 返回按 lo 降序的 buckets）。
//
// data:  { buckets:[{lo,hi,lp,profit,units}], step, acq, acq_mark?, title? }
//        buckets 按 lo 降序（从高比例区间向下做累计）。
// 尺寸：manifest.width / manifest.height（<Chart :width/:height> 会覆盖）；width=0 用 640。
export default async function render({ data, manifest }) {
  const buckets = Array.isArray(data?.buckets) ? data.buckets : [];
  const step = Number(data?.step) || 100;
  const acq = Number(data?.acq) || 0;
  const marker = data?.acq_mark != null ? Number(data.acq_mark) : acq;
  const title = data?.title ? String(data.title) : '';

  const width = manifest?.width > 0 ? manifest.width : 640;

  // 布局常量（与 lp.html drawHisto 保持一致）
  const ratioW = 60;
  const usable = width - ratioW;
  const centerW = 300;
  const cx = usable / 2;
  const halfW = Math.max(20, (usable - centerW) / 2);
  const rowH = 16;
  const barH = 16;
  const pad = 4;
  const titleH = title ? 26 : 0;

  // 降序排列后做累计（高区间 -> 低区间）
  const sorted = [...buckets].sort((a, b) => Number(b.lo) - Number(a.lo));
  let accLP = 0;
  let accP = 0;
  const rows = sorted.map((b) => {
    accLP += Number(b.lp) || 0;
    accP += Number(b.profit) || 0;
    return { lo: Number(b.lo) || 0, lp: accLP, profit: accP };
  });

  const H = titleH + rows.length * rowH + pad;

  const svg = d3
    .select(document.body)
    .append('svg')
    .attr('width', width)
    .attr('height', H)
    .attr('viewBox', `0 0 ${width} ${H}`)
    .attr('font-family', 'Noto Sans SC');

  svg.append('rect').attr('x', 0).attr('y', 0).attr('width', width).attr('height', H).attr('fill', '#0f161e');
  if (title) {
    svg.append('text').attr('x', 8).attr('y', 17).attr('font-size', 13).attr('fill', '#8b98a8').text(title);
  }
  if (!rows.length) {
    svg
      .append('text')
      .attr('x', width / 2)
      .attr('y', titleH + 24)
      .attr('text-anchor', 'middle')
      .attr('font-size', 13)
      .attr('fill', '#7d8b9c')
      .text('无数据');
    return { main: svg.node().outerHTML };
  }

  const maxLP = accLP || 1;
  const xLP = d3.scaleLinear().domain([0, maxLP]).range([0, halfW]);
  const posVals = rows.map((r) => r.profit).filter((v) => v > 0);
  const negVals = rows.map((r) => -r.profit).filter((v) => v > 0);
  const xPos = d3.scaleLinear().domain([0, posVals.length ? Math.max(...posVals) : 1]).range([0, halfW]);
  const xNeg = d3.scaleLinear().domain([0, negVals.length ? Math.max(...negVals) : 1]).range([0, halfW]);
  const profitW = (r) => (r.profit < 0 ? xNeg(-r.profit) : xPos(r.profit));

  const g = svg.append('g').attr('transform', `translate(0,${titleH + pad})`);
  const rgs = g
    .selectAll('g.row')
    .data(rows)
    .join('g')
    .attr('class', 'row')
    .attr('transform', (_r, i) => `translate(0,${i * rowH})`);

  // 行透明度：正利润 0.4 → 1.0（最大正值=1）；负利润固定 0.2。
  const pMin = posVals.length ? Math.min(...posVals) : 0;
  const pMax = posVals.length ? Math.max(...posVals) : 0;
  rgs.attr('opacity', (r) =>
    r.profit < 0 ? 0.2 : pMax > pMin ? 0.4 + (0.6 * (r.profit - pMin)) / (pMax - pMin) : 1,
  );

  // 右列：利润率条（正：黄，左对齐；负：红，右对齐），置于 % 文字之下。
  if (acq > 0) {
    const colX = width - ratioW;
    const ratio = (r) => (r.lp > 0 ? r.profit / (r.lp * acq) : 0);
    const rMax = Math.max(...rows.map((r) => Math.abs(ratio(r))), 1e-9);
    const rw = (r) => Math.max(1, (Math.abs(ratio(r)) / rMax) * ratioW);
    rgs
      .append('rect')
      .attr('height', barH)
      .attr('y', 0)
      .attr('fill', (r) => (ratio(r) < 0 ? '#e74c3c' : '#ffd166'))
      .attr('width', (r) => rw(r))
      .attr('x', (r) => (ratio(r) < 0 ? width - rw(r) : colX));
  }

  // 左半：累计 LP 消耗（蓝，左对齐）。
  rgs
    .append('rect')
    .attr('x', 0)
    .attr('y', 0)
    .attr('height', barH)
    .attr('fill', '#2563eb')
    .attr('width', (r) => Math.max(1, xLP(r.lp)));

  // 右半：累计净利润（右对齐，正负独立刻度）。
  rgs
    .append('rect')
    .attr('y', 0)
    .attr('height', barH)
    .attr('fill', (r) => (r.profit < 0 ? '#e74c3c' : '#2ecc71'))
    .attr('width', (r) => Math.max(1, profitW(r)))
    .attr('x', (r) => usable - Math.max(1, profitW(r)));

  // 右列：利润率百分比。
  if (acq > 0) {
    rgs
      .append('text')
      .attr('x', width - ratioW + 4)
      .attr('y', 12)
      .attr('text-anchor', 'start')
      .attr('font-size', 12)
      .attr('fill', '#ffffff')
      .attr('stroke', '#000')
      .attr('stroke-width', 2.5)
      .attr('paint-order', 'stroke')
      .text((r) => (r.lp > 0 ? `${((r.profit / (r.lp * acq)) * 100).toFixed(1)}%` : '—'));
  }

  // 中点：区间居中，LP 值在其左、利润值在其右（按区间文本宽度定位）。
  rgs
    .append('text')
    .attr('class', 'intv')
    .attr('x', cx)
    .attr('y', 12)
    .attr('text-anchor', 'middle')
    .attr('font-size', 12)
    .attr('fill', '#e6eef7')
    .attr('stroke', '#000')
    .attr('stroke-width', 2.5)
    .attr('paint-order', 'stroke')
    .text((r) => `${fullNum(r.lo)}+`);
  rgs
    .append('text')
    .attr('class', 'lpv')
    .attr('y', 12)
    .attr('text-anchor', 'end')
    .attr('font-size', 12)
    .attr('fill', '#7fb0ff')
    .attr('stroke', '#000')
    .attr('stroke-width', 2.5)
    .attr('paint-order', 'stroke')
    .text((r) => fmt(r.lp));
  rgs
    .append('text')
    .attr('class', 'pfv')
    .attr('y', 12)
    .attr('text-anchor', 'start')
    .attr('font-size', 12)
    .attr('fill', (r) => (r.profit < 0 ? '#ff8f8f' : '#7fe0a0'))
    .attr('stroke', '#000')
    .attr('stroke-width', 2.5)
    .attr('paint-order', 'stroke')
    .text((r) => fmt(r.profit));
  // 真实 LP 比例（净利润 ÷ 累计消耗 LP，ISK/LP），位于净利润右侧。
  rgs
    .append('text')
    .attr('class', 'rv')
    .attr('y', 12)
    .attr('text-anchor', 'start')
    .attr('font-size', 12)
    .attr('fill', '#ffd166')
    .attr('stroke', '#000')
    .attr('stroke-width', 2.5)
    .attr('paint-order', 'stroke')
    .text((r) => (r.lp > 0 ? fmt(r.profit / r.lp) : '—'));

  // linkedom 无 getComputedTextLength：按字符宽度估算区间文本宽度来放置两侧数值。
  rgs.each(function () {
    const gg = d3.select(this);
    const half = textWidth(`${fullNum(gg.datum().lo)}+`, 12) / 2 + 8;
    gg.select('text.lpv').attr('x', cx - half);
    gg.select('text.pfv').attr('x', cx + half);
    const wp = textWidth(fmt(gg.datum().profit), 12);
    gg.select('text.rv').attr('x', cx + half + wp + 10);
  });

  // 行分隔线。
  rgs
    .append('line')
    .attr('x1', 0)
    .attr('x2', width)
    .attr('y1', rowH - 0.5)
    .attr('y2', rowH - 0.5)
    .attr('stroke', '#1e2733');

  // 收购价标记：高亮所在区间并画一条带标签的虚线。
  if (marker > 0) {
    let idx = -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].lo <= marker && (step <= 0 || marker < rows[i].lo + step)) {
        idx = i;
        break;
      }
    }
    if (idx < 0) {
      for (let i = 0; i < rows.length - 1; i++) {
        if (rows[i].lo >= marker && marker > rows[i + 1].lo) {
          idx = i;
          break;
        }
      }
    }
    if (idx < 0) idx = marker >= rows[0].lo ? 0 : rows.length - 1;
    const y = titleH + pad + idx * rowH;
    const yBottom = y + rowH;
    svg
      .append('rect')
      .attr('x', 0)
      .attr('width', width)
      .attr('y', y)
      .attr('height', rowH)
      .attr('fill', '#ffd166')
      .attr('opacity', 0.16);
    svg
      .append('line')
      .attr('x1', 0)
      .attr('x2', width)
      .attr('y1', yBottom - 0.5)
      .attr('y2', yBottom - 0.5)
      .attr('stroke', '#ffd166')
      .attr('stroke-width', 1.5)
      .attr('stroke-dasharray', '5 3');
    svg
      .append('text')
      .attr('x', 4)
      .attr('y', Math.max(11, yBottom - 3))
      .attr('text-anchor', 'start')
      .attr('font-size', 11)
      .attr('fill', '#ffd166')
      .attr('stroke', '#000')
      .attr('stroke-width', 2.5)
      .attr('paint-order', 'stroke')
      .text(`收购价 ${fullNum(marker)}`);
  }

  return { main: svg.node().outerHTML };
}

// 千分位缩写：1.23K / 4.56M / 7.89B。
function fmt(n) {
  if (n == null) return '—';
  n = Number(n);
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return String(Math.round(n));
}

// 完整数字（千分位，无 K/M/B）。
function fullNum(n) {
  if (n == null || n === '') return '—';
  return Math.round(Number(n)).toLocaleString('en-US');
}

// 文本宽度估算：CJK 记 1em，其余按 ~0.58em（近似值，供居中定位用）。
function textWidth(s, size) {
  let w = 0;
  for (const ch of String(s)) {
    w += ch.codePointAt(0) > 0x2e80 ? 1 : 0.58;
  }
  return w * size;
}
