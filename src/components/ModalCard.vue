<template>
  <div class="ui-mask" @click.self="emit('close')">
    <div class="ui-modal" :class="[tone, { flex }]" :style="{ width: `min(${width}px, calc(100% - 24px))` }">
      <div class="ui-head">
        <b>{{ title }}</b>
        <button class="ui-close" :title="closeTitle ?? t('关闭（Esc）')" @click="emit('close')">✕</button>
      </div>
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { t } from '../i18n/index.ts'
import { useEscape } from './useUi.ts'

const props = withDefaults(
  defineProps<{
    title: string
    width?: number
    closeTitle?: string
    tone?: 'light' | 'warm'
    flex?: boolean
    extraKeys?: readonly string[]
  }>(),
  { width: 440, tone: 'light', flex: false }
)
const emit = defineEmits<{ close: [] }>()
useEscape(() => emit('close'), props.extraKeys)
</script>

<style scoped>
.ui-mask {
  position: fixed;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
}

.ui-modal {
  max-height: calc(100% - 24px);
  overflow: auto;
  padding: 12px 14px;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
  font-size: 14px;
}

.ui-modal.flex {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ui-modal.warm {
  padding: 12px 16px 14px;
  background: #fbf6ea;
}

.ui-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 16px;
}

.ui-modal.warm .ui-head {
  font-size: 17px;
}

.ui-close {
  width: 34px;
  height: 34px;
  border: none;
  border-radius: 10px;
  background: #eee;
  cursor: pointer;
}

.ui-modal.warm .ui-close {
  background: #ece4d2;
}
</style>
