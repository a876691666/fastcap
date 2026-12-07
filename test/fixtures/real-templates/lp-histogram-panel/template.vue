<div class="flex flex-col" style="width:672px;background:#0b0f14;padding:16px;font-family:'Noto Sans SC'">
  <div style="font-size:13px;color:#8b98a8">{{ data.title }}</div>

  <div v-if="data.corp" class="flex flex-row items-center" style="margin-top:6px">
    <span style="font-size:13px;color:#d7e0ea">{{ data.faction }}</span>
    <span style="font-size:13px;color:#7d8b9c;margin:0 6px">›</span>
    <span style="font-size:13px;color:#d7e0ea">{{ data.corp }}</span>
  </div>

  <div style="margin:10px 0 8px;font-size:12px;color:#7d8b9c">
    <span style="color:#2563eb">■</span> LP消耗(左) &nbsp;
    <span style="color:#2ecc71">■</span> 净利润(右·正) &nbsp;
    <span style="color:#e74c3c">■</span> 净利润(右·负) &nbsp;
    <span style="color:#ffd166">数字</span> 真实比例(净利润÷LP)<template v-if="data.chart && data.chart.acq > 0"> &nbsp;
    <span style="color:#ffd166">■</span> 利润率(右列·正) &nbsp;
    <span style="color:#e74c3c">■</span> 利润率(右列·负)</template>
  </div>

  <Chart id="lp-histogram" :data="data.chart" />
</div>
