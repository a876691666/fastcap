<!--
  砸单比例表（仅表格）— 对应 tiny-market 接口 GET /lp/matrix。
  直接把该接口响应体作为 data 传入：data.offers[] 为每行 offer，
  字段：offer_id / name_zh / name_en / type_id / is_blueprint / quantity /
        lp_cost / isk_cost / product_quantity / dump_lp / dump_isk /
        dump.{ product_price, material_cost, material_cost_best, profit, ratio }。
  可选 data.acq（收购 LP 价 ISK/LP）：>0 时按「出货LP × acq」从 ISK 中扣除。
  列宽合计 1360：物品 290 + 数量 90 + 兑换LP 100 + 兑换ISK 110 + 出货LP 210
               + 材料(最优) 120 + 材料(累计) 120 + 产物价 120 + 利润 120 + 比例 80。
-->
<div style="display:flex;flex-direction:column;width:1360px;background:#0f161e;font-family:'Noto Sans SC';font-size:12px;color:#d7e0ea">
  <div style="display:flex;width:1360px">
    <div style="display:flex;width:800px;align-items:center;justify-content:center;padding:7px 8px;color:#8b98a8;border-bottom:1px solid #263241">物品 · 兑换成本</div>
    <div style="display:flex;width:560px;align-items:center;justify-content:center;padding:7px 8px;color:#8b98a8;border-bottom:1px solid #263241">砸单 · 产物买价/材料卖价</div>
  </div>

  <div style="display:flex;width:1360px;color:#7d8b9c">
    <div style="display:flex;width:290px;align-items:center;padding:6px 8px;border-bottom:1px solid #16202b">物品</div>
    <div style="display:flex;width:90px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">数量</div>
    <div style="display:flex;width:100px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">兑换LP</div>
    <div style="display:flex;width:110px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">兑换ISK</div>
    <div style="display:flex;width:210px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">出货LP(ISK)</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">材料(最优)</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">材料(累计)</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">产物价</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">利润</div>
    <div style="display:flex;width:80px;align-items:center;justify-content:flex-end;padding:6px 8px;border-bottom:1px solid #16202b">比例</div>
  </div>

  <div v-for="o in data.offers" :key="o.offer_id" style="display:flex;width:1360px">
    <div style="display:flex;width:290px;align-items:baseline;padding:7px 8px;border-bottom:1px solid #16202b;overflow:hidden">
      <span style="display:flex;overflow:hidden;white-space:nowrap">{{ o.name_zh || o.name_en || o.type_id }}</span>
      <span v-if="o.is_blueprint" style="display:flex;padding:1px 7px;margin-left:6px;border-radius:6px;background:#16202b;color:#9fb0c3;font-size:11px">蓝图</span>
    </div>
    <div style="display:flex;width:90px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ Math.round(o.quantity).toLocaleString('en-US') }}</div>
    <div style="display:flex;width:100px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ Math.round(o.lp_cost).toLocaleString('en-US') }}</div>
    <div style="display:flex;width:110px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))(o.isk_cost) }}</div>
    <div style="display:flex;width:210px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b"
         :style="{ backgroundColor: (adj => adj === 0 ? 'transparent' : (adj < 0 ? ['#3a1414','#5c1a1a','#8f2b2b','#c0392b','#e74c3c'] : ['#0e2a1b','#12492b','#196f3d','#229954','#2ecc71'])[Math.min(4, Math.floor(Math.abs(adj) / Math.max(1, ...(data.offers||[]).map(x => Math.abs((x.dump_isk||0) - ((data.acq_on===false)?0:(data.acq||0)) * (x.dump_lp||0)))) * 5))])((o.dump_isk||0) - ((data.acq_on===false)?0:(data.acq||0)) * (o.dump_lp||0)) }">{{ Math.round(o.dump_lp).toLocaleString('en-US') }} ({{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))((o.dump_isk||0) - ((data.acq_on===false)?0:(data.acq||0)) * (o.dump_lp||0)) }})</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))(o.dump && o.dump.material_cost_best) }}</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))(o.dump && o.dump.material_cost) }}</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))(o.dump && o.dump.product_price * (o.product_quantity || o.quantity)) }}</div>
    <div style="display:flex;width:120px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ (v => v==null ? '—' : (Math.abs(v) >= 1e9 ? (v/1e9).toFixed(2)+'B' : Math.abs(v) >= 1e6 ? (v/1e6).toFixed(2)+'M' : Math.abs(v) >= 1e3 ? (v/1e3).toFixed(2)+'K' : String(Math.round(v))))(o.dump && o.dump.profit) }}</div>
    <div style="display:flex;width:80px;align-items:center;justify-content:flex-end;padding:7px 8px;border-bottom:1px solid #16202b">{{ o.dump == null ? '—' : Math.round(o.dump.ratio).toLocaleString('en-US') }}</div>
  </div>

  <div v-if="!data.offers || !data.offers.length" style="display:flex;width:1360px;color:#7d8b9c;padding:10px 8px">无数据</div>
</div>
