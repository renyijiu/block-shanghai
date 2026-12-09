<template>
  <ModalCard :title="`${icon} ${shop.name}`" @close="emit('close')">
    <div class="list">
      <div v-for="r in rows" :key="r.id" class="ui-row">
        <div class="ui-info">
          <div class="ui-name">
            {{ r.name }}
            <span v-if="r.when" class="ui-tag" :class="{ open: r.open }">{{ r.when }}</span>
            <span v-if="r.have" class="ui-tag have">{{ r.have }}</span>
          </div>
          <div class="ui-meta">{{ r.desc }}</div>
        </div>
        <button class="ui-go go" :disabled="!r.open || money < r.price" @click="buy(r.id)">{{ r.open ? `${r.verb} ¥${r.price}` : t('没到季节') }}</button>
      </div>
    </div>
    <div class="foot">
      <span>{{ t('钱包 ¥{money}', { money }) }}</span>
      <span v-if="message" :class="{ bad: !ok }">{{ message }}</span>
    </div>
  </ModalCard>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Game } from '../engine/Game.ts'
import { foodAvailable, foodWhen } from '../engine/life/progress.ts'
import { t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

const props = defineProps<{ game: Game; shopId: string }>()
const emit = defineEmits<{ close: []; bought: [message: string] }>()
const game = props.game
const content = game.city.content
const shop = content.shops.find((s) => s.id === props.shopId)!
const icon = { food: '🥟', gift: '🎁', coffee: '☕' }[shop.kind]
const money = ref(game.money)
const message = ref('')
const ok = ref(true)
const tick = ref(0)

const rows = computed(() => {
  void tick.value
  const now = new Date()
  const hour = game.clock.daySeconds / 3600
  return shop.items.flatMap((id) => {
    const f = content.foods.find((x) => x.id === id)
    if (f) return [{ id, name: f.name, desc: f.desc, price: f.price, verb: t(f.id === 'coffee' ? '来一杯' : '吃'), when: foodWhen(f), open: foodAvailable(f, now, hour), have: game.life.foods[id] !== undefined ? t('吃过') : '' }]
    const s = content.souvenirs.find((x) => x.id === id)
    if (!s || s.price === undefined) return []
    const n = game.life.items[id] ?? 0
    return [{ id, name: s.name, desc: s.desc, price: s.price, verb: t('买'), when: '', open: true, have: n ? t('背包里有 {n} 个', { n }) : '' }]
  })
})

function buy(id: string) {
  const r = game.buy(shop.id, id)
  ok.value = r.ok
  message.value = r.message
  money.value = game.money
  tick.value++
  if (r.ok) emit('bought', r.message)
}
</script>

<style scoped>
.list {
  margin-top: 8px;
}

.go {
  --go-bg: #c8452f;
  min-width: 84px;
  padding: 8px 12px;
}

.foot {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-top: 6px;
  padding-top: 8px;
  border-top: 1px solid #eee;
  color: #555;
  font-size: 13px;
}

.foot .bad {
  color: #c8282a;
}
</style>
