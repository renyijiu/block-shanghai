<template>
  <ModalCard :title="`⛴ ${pier}`" @close="emit('close')">
    <div class="list">
      <div v-for="r in rows" :key="r.id" class="ui-row">
        <div class="ui-info">
          <div class="ui-name">{{ r.name }} <small>{{ r.to }}</small></div>
          <div class="ui-meta">{{ t('下一班 {time}', { time: r.next }) }}{{ r.wait > 0 ? t('（{m} 分钟后）', { m: r.wait }) : t('（马上开）') }} · {{ t('航程约 {m} 分钟', { m: r.minutes }) }} · {{ r.hours }}</div>
          <div v-if="r.note" class="note">{{ r.note }}</div>
        </div>
        <button class="ui-go go" :disabled="money < r.fare" @click="emit('board', r.berth)">{{ t('上船') }} ¥{{ r.fare }}</button>
      </div>
    </div>
    <div v-if="rows.some((r) => money < r.fare)" class="ui-hint">{{ t('钱包里只有 {money} 元', { money }) }}</div>
  </ModalCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Game } from '../engine/Game.ts'
import { formatClock } from '../engine/state/clock.ts'
import { arrivalOf, nextDeparture } from '../engine/transport/boats.ts'
import type { Pier } from '../engine/transport/BoatSystem.ts'
import { t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

const props = defineProps<{ game: Game; pier: string }>()
const emit = defineEmits<{ close: []; board: [berth: Pier] }>()
const money = props.game.money

const rows = computed(() => {
  const g = props.game
  const now = g.clock.seconds
  return (g.boats?.linesAt(props.pier) ?? []).map((berth) => {
    const l = berth.line
    const dep = nextDeparture(l, berth.index, now)
    const to = l.kind === 'ferry' ? t('开往{to}', { to: l.piers[1 - berth.index]! }) : (l.route ?? t('往返'))
    return {
      id: `${l.id}-${berth.index}`,
      berth,
      name: l.name,
      to,
      fare: l.fare,
      next: formatClock(dep % 86400),
      wait: Math.round((dep - now) / 60),
      minutes: Math.round((arrivalOf(l, dep) - dep) / 60),
      hours: `${formatClock(l.first)}–${formatClock(l.last)}`,
      note: l.kind === 'cruise' ? t('18:30 以后两岸亮灯，夜游最好看；船上可以按 P 拍照') : ''
    }
  })
})
</script>

<style scoped>
.list {
  margin-top: 8px;
}

.note {
  color: #a0682a;
  font-size: 12px;
}

.go {
  --go-bg: #2a6fb5;
}
</style>
