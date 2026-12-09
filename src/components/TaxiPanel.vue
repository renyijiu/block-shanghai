<template>
  <ModalCard :title="t('🚕 打车')" flex @close="emit('close')">
    <p class="ui-intro intro">{{ t('起步价 14 元（3 公里），之后每公里 2.5 元，15 公里以上 3.6 元；夜里 23 点到 5 点加三成。在景点旁边的马路上下车。') }}</p>
    <input v-model="q" class="search" :placeholder="t('搜景点或区名')" />
    <div class="list">
      <div v-for="r in rows" :key="r.id" class="ui-row row">
        <div class="ui-info">
          <div class="ui-name name">{{ r.found ? r.name : '？？？' }} <small>{{ r.district }}</small></div>
          <div class="ui-meta">{{ t('{km} 公里 · 约 {m} 分钟', { km: r.km, m: r.minutes }) }}</div>
        </div>
        <button class="ui-go go" :disabled="money < r.fare" @click="emit('go', r.id)">¥{{ r.fare }}</button>
      </div>
    </div>
    <div class="ui-hint hint">{{ t('钱包 ¥{money} · 还没发现的景点也能去，到了才知道是哪儿', { money }) }}</div>
  </ModalCard>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Game } from '../engine/Game.ts'
import { t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

const props = defineProps<{ game: Game }>()
const emit = defineEmits<{ close: []; go: [id: string] }>()
const game = props.game
const money = game.money
const q = ref('')
const districts = game.city.config.districts as Record<string, { name: string } | undefined>

const all = (game.landmarks?.placed ?? [])
  .map((p) => {
    const quote = game.rides.taxiQuote(p.x, p.z)
    return { id: p.def.id, name: p.def.name, district: districts[p.def.district]?.name ?? '', found: game.landmarks!.found.has(p.def.id), ...quote }
  })
  .filter((r) => r.km > 0.3)
  .sort((a, b) => a.km - b.km)
const rows = computed(() => {
  const s = q.value.trim().toLowerCase()
  return s ? all.filter((r) => r.district.toLowerCase().includes(s) || (r.found && r.name.toLowerCase().includes(s))) : all
})
</script>

<style scoped>
.intro {
  font-size: 12px;
  margin: 6px 0;
}

.search {
  padding: 8px 10px;
  border: 1px solid #ddd;
  border-radius: 8px;
  font-family: inherit;
  font-size: 14px;
}

.list {
  flex: 1;
  overflow: auto;
  margin-top: 6px;
}

.row {
  padding: 8px 0;
}

.name {
  font-size: 14px;
}

.go {
  --go-bg: #f2b705;
  --go-fg: #222;
  min-width: 64px;
  padding: 7px 12px;
}

.go:disabled {
  background: #ddd;
  color: #999;
}

.hint {
  color: #888;
}
</style>
