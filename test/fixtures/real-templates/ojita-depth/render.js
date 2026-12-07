import * as d3 from 'd3';

/**
 * ojita 盘口深度图（chart 模板，无 Vue）。
 *
 * 数据（后端 `ojita_depth::payload` 产生）：
 * {
 *   title: string,            // 中文名（缺失时用 name_en）
 *   name_en: string,
 *   region: string,           // 如「星域 10000002」「PLEX 全球市场」
 *   best_buy: number|null,
 *   best_sell: number|null,
 *   mid_price: number|null,   // 中间价 = (买一 + 卖一) / 2
 *   spread_pct: number|null,
 *   step: number,             // 价格档距（取整后的档位宽度）
 *   buy:  { orders: number, volume: number, value: number },
 *   sell: { orders: number, volume: number, value: number },
 *   bins: [{ side: "buy"|"sell", lo, hi, qty, value }],  // 已按价格从高到低
 *   filtered: number,
 *   alt_total: number,        // 在线搜索命中的候选总数（含首选项）
 *   alternatives: [{ name: string, name_en: string }]  // 其它候选，图下方候选区
 * }
 *
 * 版式：单套列的盘口表（买卖同列，不镜像），中间插一行「中间价」：
 *   方向 | 价格区间 | 数量 | 总价 ISK | 挂单量柱
 */

const FONT = 'Noto Sans SC, PingFang SC, Microsoft YaHei, sans-serif';
const BG = '#0B1220';
const BAND = '#0D1626';
const LINE = '#1E293B';
const TEXT = '#E2E8F0';
const MUTED = '#94A3B8';
const GREEN = '#22C55E';
const RED = '#EF4444';
const GREEN_TEXT = '#4ADE80';
const RED_TEXT = '#F87171';
const ACCENT = '#7DD3FC';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const truncate = (s, n) => {
  const str = String(s ?? '');
  return str.length > n ? `${str.slice(0, n - 1)}…` : str;
};

/** 去掉小数尾零: 150.00 → 150, 126.80 → 126.8 */
const trimZeros = (s) => s.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');

/** 价格：大数按 M/K 压缩。 */
const fmtPrice = (v) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `${trimZeros((v / 1e9).toFixed(2))}B`;
  if (a >= 1e6) return `${trimZeros((v / 1e6).toFixed(2))}M`;
  if (a >= 1e4) return `${trimZeros((v / 1e3).toFixed(1))}K`;
  if (a >= 100) return String(Math.round(v));
  if (a >= 1) return trimZeros(v.toFixed(2));
  return trimZeros(v.toFixed(4));
};

/** 档位边界：小数位随档距走，避免 0.025 的档被压成 2 位小数。 */
const fmtBound = (v, step) => {
  const a = Math.abs(v);
  if (a >= 1e4) return fmtPrice(v);
  const decimals = Math.min(4, Math.max(2, Math.ceil(-Math.log10(Math.max(step, 1e-9))) + 1));
  return trimZeros(v.toFixed(decimals));
};

/** 数量：完整数字 + 千分位（不做 K/M/B 缩写）。 */
const fmtInt = (v) => {
  const n = Math.round(Number(v) || 0);
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
};

/** 总价（ISK）：千分位到 K/M/B/T 缩略。 */
const fmtIsk = (v) => {
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
};

const fmtPct = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? '-' : `${Number(v).toFixed(2)}%`;

export default async function render({ data }) {
  const d = data || {};
  const rows = (Array.isArray(d.bins) ? d.bins : [])
    .filter((b) => b && (b.side === 'buy' || b.side === 'sell'))
    .map((b) => ({
      side: b.side,
      lo: num(b.lo),
      hi: num(b.hi),
      qty: num(b.qty),
      value: num(b.value),
    }))
    .sort((a, b) => b.hi - a.hi); // 价格高 → 低

  // 其它候选：首选项是标题，其余在图下方候选区（列表排版全在这里，后端只给名称）
  const alts = (Array.isArray(d.alternatives) ? d.alternatives : [])
    .map((a) => ({
      name: String((a && a.name) || '').trim(),
      en: String((a && a.name_en) || '').trim(),
    }))
    .filter((a) => a.name);
  const altTotal = Math.max(num(d.alt_total) || alts.length, alts.length);

  const sells = rows.filter((r) => r.side === 'sell');
  const buys = rows.filter((r) => r.side === 'buy');
  const mid = d.mid_price === null || d.mid_price === undefined ? null : Number(d.mid_price);
  const showMid = mid !== null && Number.isFinite(mid);

  const W = 560;
  const headerH = 168;
  const bottomPad = 12; // 最后一行与画布底边的留白（底部不再有脚注行）
  const rowH = 22;
  const totalRows = rows.length + (showMid ? 1 : 0);
  const altRowH = 18;
  const altH = alts.length ? 30 + alts.length * altRowH : 0;
  const H = Math.max(280, headerH + Math.max(totalRows, 1) * rowH + bottomPad + altH);

  const step = num(d.step);
  const maxQty = Math.max(1, ...rows.map((r) => r.qty));

  // 列宽按实际内容算（不预留固定空位），左侧文字区能压多紧就多紧
  const estW = (s, size) => {
    let w = 0;
    for (const ch of String(s)) {
      if (ch === ' ') w += 0.3;
      else if (/[0-9]/.test(ch)) w += 0.58;
      else if (/[,.–\-—:()/·]/.test(ch)) w += 0.42;
      else if (/[A-Za-z]/.test(ch)) w += 0.6;
      else w += 1.0;
    }
    return w * size * 1.06 + 2;
  };
  const rangeText = (r) => `${fmtBound(r.lo, step)}–${fmtBound(r.hi, step)}`;
  const wRange = Math.max(...rows.map((r) => estW(rangeText(r), 13.5)), estW('价格区间', 13));
  const wQty = Math.max(...rows.map((r) => estW(fmtInt(r.qty), 14.5)), estW('数量', 13));
  const wVal = Math.max(...rows.map((r) => estW(fmtIsk(r.value), 13)), estW('总价 ISK', 13));

  const colSide = 10;
  const colRange = 46; // 「方向」两字约 26px，34 会让表头与「价格区间」叠字
  const qtyRight = colRange + wRange + 12 + wQty;
  const valRight = qtyRight + 10 + wVal;
  const barX = valRight + 10;
  const barMax = Math.max(120, W - 12 - barX);

  const svg = d3
    .select(document.body)
    .append('svg')
    .attr('width', W)
    .attr('height', H)
    .attr('viewBox', `0 0 ${W} ${H}`)
    .attr('font-family', FONT);

  svg.append('rect').attr('width', W).attr('height', H).attr('fill', BG);

  // ---------------- 头部 ----------------
  const nameZh = String(d.title || '').trim();
  const nameEn = String(d.name_en || '').trim();
  const title = truncate(nameZh || nameEn || '未知物品', 24);

  svg
    .append('text')
    .attr('x', 12)
    .attr('y', 40)
    .attr('fill', '#F8FAFC')
    .attr('font-size', 26)
    .attr('font-weight', 700)
    .text(title);

  if (nameEn && nameEn !== title) {
    svg
      .append('text')
      .attr('x', 12)
      .attr('y', 62)
      .attr('fill', MUTED)
      .attr('font-size', 15)
      .text(truncate(nameEn, 60));
  }

  svg
    .append('text')
    .attr('x', W - 12)
    .attr('y', 40)
    .attr('fill', ACCENT)
    .attr('font-size', 15)
    .attr('text-anchor', 'end')
    .text(d.region || '');

  svg.append('line').attr('x1', 12).attr('x2', W - 12).attr('y1', 74).attr('y2', 74).attr('stroke', LINE);

  // 指标格：买一 / 中间价 / 卖一 / 价差
  const priceOrDash = (v) =>
    v === null || v === undefined || !Number.isFinite(Number(v)) ? '-' : fmtPrice(Number(v));
  const stats = [
    { label: '买一 BID', value: priceOrDash(d.best_buy), color: GREEN },
    { label: '中间价 MID', value: priceOrDash(mid), color: ACCENT },
    { label: '卖一 ASK', value: priceOrDash(d.best_sell), color: RED },
    { label: '价差 SPREAD', value: fmtPct(d.spread_pct), color: TEXT },
  ];
  stats.forEach((s, i) => {
    const x = 10 + i * 140;
    svg.append('text').attr('x', x).attr('y', 92).attr('fill', MUTED).attr('font-size', 13).text(s.label);
    svg
      .append('text')
      .attr('x', x)
      .attr('y', 116)
      .attr('fill', s.color)
      .attr('font-size', 22)
      .attr('font-weight', 600)
      .text(s.value);
  });

  // 两侧汇总: 笔数 · 数量 · 总价（两行放不下时自动缩字号，避免左右相撞）
  const summaryText = (name, side) => {
    const orders = num(side?.orders);
    const base = `${name} ${orders} 笔`;
    return orders > 0
      ? `${base} · 数量 ${fmtInt(num(side?.volume))} · 总价 ${fmtIsk(num(side?.value))}`
      : base;
  };
  const buySummary = summaryText('买盘', d.buy);
  const sellSummary = summaryText('卖盘', d.sell);
  let sumSize = 10;
  for (const s of [14, 13, 12, 11, 10.5, 10]) {
    if (estW(buySummary, s) + estW(sellSummary, s) + 12 <= W - 24) {
      sumSize = s;
      break;
    }
  }
  svg.append('text').attr('x', 12).attr('y', 138).attr('fill', GREEN).attr('font-size', sumSize).text(buySummary);
  svg
    .append('text')
    .attr('x', W - 12)
    .attr('y', 138)
    .attr('fill', RED)
    .attr('font-size', sumSize)
    .attr('text-anchor', 'end')
    .text(sellSummary);

  // ---------------- 表头 ----------------
  const top = headerH;
  const captions = [
    { x: colSide, anchor: 'start', text: '方向' },
    { x: colRange, anchor: 'start', text: '价格区间' },
    { x: qtyRight, anchor: 'end', text: '数量' },
    { x: valRight, anchor: 'end', text: '总价 ISK' },
    { x: barX, anchor: 'start', text: '挂单量' },
  ];
  captions.forEach((c) => {
    svg
      .append('text')
      .attr('x', c.x)
      .attr('y', top - 6)
      .attr('fill', MUTED)
      .attr('font-size', 13)
      .attr('text-anchor', c.anchor)
      .text(c.text);
  });

  if (totalRows === 0) {
    svg
      .append('text')
      .attr('x', W / 2)
      .attr('y', top + 60)
      .attr('fill', MUTED)
      .attr('font-size', 19)
      .attr('text-anchor', 'middle')
      .text('无盘口数据');
  }

  let rowIndex = 0;

  const drawRow = (r) => {
    const y = top + rowIndex * rowH;
    const midY = y + rowH / 2 + 4.5;
    const isBuy = r.side === 'buy';
    const color = isBuy ? GREEN : RED;
    const textColor = isBuy ? GREEN_TEXT : RED_TEXT;

    if (rowIndex % 2 === 0) {
      svg
        .append('rect')
        .attr('x', 16)
        .attr('y', y)
        .attr('width', W - 32)
        .attr('height', rowH)
        .attr('fill', BAND);
    }

    svg
      .append('text')
      .attr('x', colSide)
      .attr('y', midY)
      .attr('fill', color)
      .attr('font-size', 13.5)
      .attr('font-weight', 700)
      .text(isBuy ? '买' : '卖');

    svg
      .append('text')
      .attr('x', colRange)
      .attr('y', midY)
      .attr('fill', '#CBD5E1')
      .attr('font-size', 13.5)
      .text(`${fmtBound(r.lo, step)}–${fmtBound(r.hi, step)}`);

    svg
      .append('text')
      .attr('x', qtyRight)
      .attr('y', midY)
      .attr('fill', textColor)
      .attr('font-size', 14.5)
      .attr('font-weight', 700)
      .attr('text-anchor', 'end')
      .text(fmtInt(r.qty));

    svg
      .append('text')
      .attr('x', valRight)
      .attr('y', midY)
      .attr('fill', MUTED)
      .attr('font-size', 13)
      .attr('text-anchor', 'end')
      .text(fmtIsk(r.value));

    const len = (r.qty / maxQty) * barMax;
    svg
      .append('rect')
      .attr('x', barX)
      .attr('y', y + 4)
      .attr('width', Math.max(len, 1.5))
      .attr('height', rowH - 8)
      .attr('rx', 2)
      .attr('fill', color)
      .attr('fill-opacity', 0.85);

    rowIndex += 1;
  };

  // 卖盘 → 中间价 → 买盘
  sells.forEach(drawRow);
  if (showMid) {
    const y = top + rowIndex * rowH;
    const midY = y + rowH / 2 + 4.5;
    svg
      .append('rect')
      .attr('x', 16)
      .attr('y', y)
      .attr('width', W - 32)
      .attr('height', rowH)
      .attr('fill', '#0E2233');
    svg.append('line').attr('x1', 16).attr('x2', W - 16).attr('y1', y).attr('y2', y).attr('stroke', '#164E63');
    svg.append('line').attr('x1', 16).attr('x2', W - 16).attr('y1', y + rowH).attr('y2', y + rowH).attr('stroke', '#164E63');
    svg
      .append('text')
      .attr('x', colSide)
      .attr('y', midY)
      .attr('fill', ACCENT)
      .attr('font-size', 13.5)
      .attr('font-weight', 700)
      .text('中间价');
    svg
      .append('text')
      .attr('x', 92)
      .attr('y', midY)
      .attr('fill', ACCENT)
      .attr('font-size', 15)
      .attr('font-weight', 700)
      .text(fmtPrice(mid));
    svg
      .append('text')
      .attr('x', W - 16)
      .attr('y', midY)
      .attr('fill', ACCENT)
      .attr('font-size', 13)
      .attr('text-anchor', 'end')
      .text(`价差 ${fmtPct(d.spread_pct)}`);
    rowIndex += 1;
  }
  buys.forEach(drawRow);

  // ---------------- 候选区（其它候选，匹配度次之） ----------------
  if (alts.length) {
    const blockTop = top + Math.max(rowIndex, 1) * rowH + 12;
    svg
      .append('line')
      .attr('x1', 12)
      .attr('x2', W - 12)
      .attr('y1', blockTop)
      .attr('y2', blockTop)
      .attr('stroke', LINE);
    const headY = blockTop + 18;
    const head =
      altTotal > alts.length
        ? `其它候选（共 ${altTotal} 个，用完整名称重发可切换）`
        : '其它候选（用完整名称重发可切换）';
    svg.append('text').attr('x', 12).attr('y', headY).attr('fill', MUTED).attr('font-size', 12.5).text(head);
    const avail = W - 24 - 22;
    alts.forEach((a, i) => {
      const y = headY + 16 + i * altRowH;
      svg
        .append('text')
        .attr('x', 12)
        .attr('y', y)
        .attr('fill', '#64748B')
        .attr('font-size', 12.5)
        .text(`${i + 2}.`);
      const label = a.en && a.en !== a.name ? `${a.name} · ${a.en}` : a.name;
      let size = 12.5;
      while (size > 10.5 && estW(label, size) > avail) size -= 0.5;
      let shown = label;
      while (estW(shown, size) > avail && shown.length > 2) {
        shown = shown.slice(0, -1);
      }
      if (shown !== label) shown = `${shown.slice(0, -1)}…`;
      svg
        .append('text')
        .attr('x', 34)
        .attr('y', y)
        .attr('fill', '#CBD5E1')
        .attr('font-size', size)
        .text(shown);
    });
  }

  const node = svg.node();
  const out = typeof serializeSvg === 'function' ? serializeSvg(node) : node.outerHTML;
  return { main: out };
}