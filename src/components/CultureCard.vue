<template>
  <ModalCard :title="`📜 ${entry.name}`" :width="420" tone="warm" :extra-keys="['KeyE']" @close="emit('close')">
    <p>{{ entry.text }}</p>
    <div class="hint">{{ t('已收进“收藏 · 文化图鉴”') }}</div>
  </ModalCard>
</template>

<script setup lang="ts">
import type { CultureDef } from '../engine/city.ts'
import { t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

// 文化牌：读一段介绍，第一次读解锁文化图鉴
defineProps<{ entry: CultureDef }>()
const emit = defineEmits<{ close: [] }>()
</script>

<style scoped>
p {
  margin: 10px 0 8px;
  line-height: 1.7;
}

.hint {
  color: #a0682a;
  font-size: 12px;
}
</style>
