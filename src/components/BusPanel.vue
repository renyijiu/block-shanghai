<template>
  <ModalCard :title="`🚌 ${t('{line} · {stop}站', { line: line.name, stop: here })}`" @close="emit('close')">
    <p class="ui-intro intro">{{ t('双层敞篷观光巴士，到头掉头往回开；坐在二层能看街景，也可以跳过直接到站。{hours}，每 {m} 分钟一班。', { hours, m: headway }) }}</p>
    <div v-for="r in rows" :key="r.to" class="ui-row">
      <div class="ui-info">
        <div class="ui-name">{{ t('去 {stop}', { stop: r.name }) }} <small>{{ r.dir }}</small></div>
        <div class="ui-meta">{{ t('下一班 {time}', { time: r.next }) }}{{ r.wait > 0 ? t('（{m} 分钟后）', { m: r.wait }) : t('（马上来）') }} · {{ t('车程约 {m} 分钟', { m: r.minutes }) }}</div>
      </div>
      <button class="ui-go" :disabled="money < line.fare" @click="emit('board', line.id, stop, r.to)">{{ t('上车') }} ¥{{ line.fare }}</button>
    </div>
    <div v-if="money < line.fare" class="ui-hint">{{ t('钱包里只有 {money} 元', { money }) }}</div>
  </ModalCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Game } from '../engine/Game.ts'
import { formatClock } from '../engine/state/clock.ts'
import { nextBus } from '../engine/transport/buses.ts'
import { t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

const props = defineProps<{ game: Game; lineId: string; stop: number }>()
const emit = defineEmits<{ close: []; board: [line: string, from: number, to: number] }>()
const line = props.game.buses!.line(props.lineId)!
const money = props.game.money
const here = line.stops[props.stop]!.name
const hours = `${formatClock(line.first)}–${formatClock(line.last)}`
const headway = Math.round(line.headway / 60)

const rows = computed(() => {
  const now = props.game.clock.seconds
  return line.stops.flatMap((s, i) => {
    if (i === props.stop) return []
    const n = nextBus(line, props.stop, i, now)
    const end = line.stops[n.dir === 0 ? line.stops.length - 1 : 0]!.name
    return [{ to: i, name: s.name, dir: t('往{end}方向', { end }), next: formatClock(n.board % 86400), wait: Math.round((n.board - now) / 60), minutes: Math.round((n.arrive - n.board) / 60) }]
  })
})
</script>

<style scoped>
.intro {
  font-size: 12px;
  margin: 6px 0 4px;
}
</style>
