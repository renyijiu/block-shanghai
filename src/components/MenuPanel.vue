<template>
  <ModalCard :title="t('☰ 菜单')" :width="360" :close-title="t('关闭')" @close="emit('close')">
    <div class="items">
      <button class="item" @click="emit('open', 'character')">{{ t('👤 形象') }}<small>{{ t('颜色、发型、帽子，或者上传皮肤') }}</small></button>
      <button class="item" @click="emit('quality')">{{ t('⚙️ 画质：{q}', { q: qualityLabel }) }}<small>{{ t('低 / 中 / 高，手机默认低；太卡会自动调低') }}</small></button>
      <button class="item" @click="emit('fullscreen')">{{ t(fullscreen ? '⛶ 退出全屏' : '⛶ 全屏') }}<small>{{ t('手机上会同时锁成横屏') }}</small></button>
      <button class="item" @click="setLocale(locale === 'zh' ? 'en' : 'zh')">{{ locale === 'zh' ? t('🌐 语言：中文') : t('🌐 语言：English') }}<small>{{ t('切换后页面会重新加载') }}</small></button>
      <button class="item" @click="emit('open', 'about')">{{ t('ℹ️ 关于') }}<small>{{ t('数据来源、致谢') }}</small></button>
    </div>
  </ModalCard>
</template>

<script setup lang="ts">
import { locale, setLocale, t } from '../i18n/index.ts'
import ModalCard from './ModalCard.vue'

defineProps<{ qualityLabel: string; fullscreen: boolean }>()
const emit = defineEmits<{ close: []; open: [what: string]; quality: []; fullscreen: [] }>()
</script>

<style scoped>
.items {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}

.item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 10px 12px;
  border: none;
  border-radius: 10px;
  background: #f4f1ea;
  font-family: inherit;
  font-size: 15px;
  text-align: left;
  cursor: pointer;
}

.item small {
  color: #888;
  font-size: 12px;
}
</style>
