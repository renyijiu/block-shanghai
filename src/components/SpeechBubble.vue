<template>
  <Transition name="say">
    <div v-if="visible && talk" :key="talk.key" class="bubble">
      <div class="who">
        {{ talk.talk.name }}<span class="ui-tag">{{ t(SPEECH[talk.talk.speech]) }}</span>
      </div>
      <div class="text">{{ talk.talk.line.text }}</div>
      <div v-if="talk.talk.line.gloss" class="gloss">{{ t('（{gloss}）', { gloss: talk.talk.line.gloss }) }}</div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import type { Talk } from '../engine/actors/NPCManager.ts'
import { t } from '../i18n/index.ts'
import { useAutoHide } from './useUi.ts'

// 路人说的话：上海话下面带普通话意思，5 秒后消失
const props = defineProps<{ talk: { talk: Talk; key: number } | null }>()
const SPEECH = { wu: '上海话', mandarin: '普通话', english: 'English' } as const
const visible = useAutoHide(() => props.talk?.key, 5000)
</script>

<style scoped>
.bubble {
  position: fixed;
  left: 50%;
  bottom: max(160px, calc(env(safe-area-inset-bottom) + 160px));
  transform: translateX(-50%);
  max-width: min(440px, calc(100% - 32px));
  padding: 10px 16px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.96);
  color: #222;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.3);
  font-size: 15px;
  line-height: 1.5;
  pointer-events: none;
}

.who {
  font-size: 12px;
  color: #777;
}

.text {
  font-weight: 700;
}

.gloss {
  color: #666;
  font-size: 13px;
}

.say-enter-active,
.say-leave-active {
  transition: opacity 0.3s;
}

.say-enter-from,
.say-leave-to {
  opacity: 0;
}
</style>
