<div class="flex flex-col p-1 pt-0 bg-white text-[10px]" style="width:100%;font-family:Arial Unicode MS, Arial">
  <div class="text-[11px] font-bold" v-if="false">
    {{ data.title }} 的任务
  </div>
  <template v-for="group in data.groups">
    <div class="mt-1 text-[11px] font-bold" :style="{color: group.color}">
      {{ group.name }}
    </div>
    <div class="mt-1 flex gap-0 relative" v-for="item in group.list">
      <div class="text-block font-bold" :style="{color: item.color}">
        {{ item.label }}:
      </div>
      <div class="text-[#666666]" :style="{color: item.color}" style="opacity: 0.6">
        {{ item.value }}
      </div>
      <div class="absolute left-0 top-0 h-full" :style="{
        background: item.color,
        width: `${item.width}%`,
        opacity: 0.15
      }"></div>
    </div>
  </template>
</div>