<!--
  搜索栏 SearchBar.vue（对齐 Window_Main:732-776 与 VieModel_VideoList.SearchHistory）
  02-主界面重构.md §B5
  9 字段下拉（VID/标题/演员/导演/制作组/发行商/标签/系列/剧情简介）
  el-autocomplete + 搜索历史候选
-->
<template>
  <div class="searchbar">
    <!-- 字段选择 -->
    <el-select v-model="fieldKey" class="field-select" size="default">
      <template #prefix>
        <el-icon style="margin-right:4px"><Search /></el-icon>
      </template>
      <el-option v-for="f in fields" :key="f.key" :label="f.label" :value="f.key">
        <div class="fld-opt">
          <el-icon :size="14" style="margin-right:8px;color:var(--el-color-primary)"><component :is="f.icon" /></el-icon>
          <span>{{ f.label }}</span>
          <span style="color:var(--window-muted-fg);margin-left:auto;font-size:11px;">{{ f.hint }}</span>
        </div>
      </el-option>
    </el-select>

    <!-- 输入框：el-autocomplete -->
    <el-autocomplete
      v-model="keyword"
      class="search-input"
      :fetch-suggestions="fetchSug"
      placeholder="输入关键词开始搜索，Enter 确认"
      size="default"
      clearable
      :debounce="180"
      @select="onSelect"
      @keyup.enter="doSearchNow">
      <template #prefix>
        <el-icon color="var(--window-muted-fg)"><Search /></el-icon>
      </template>
      <template #suffix>
        <el-button v-if="keyword" circle size="small" text @click="clearKw">
          <el-icon :size="15"><Close /></el-icon>
        </el-button>
      </template>
      <template #default="{ item }">
        <div class="sug-row">
          <el-icon v-if="item.type==='hist'" :size="14" style="margin-right:6px;color:var(--el-color-info)"><Clock /></el-icon>
          <el-icon v-else :size="14" style="margin-right:6px;color:var(--el-color-primary)"><Promotion /></el-icon>
          <span class="sug-kw text-ellipsis">{{ item.value }}</span>
          <span v-if="item.field" class="sug-field">{{ item.field }}</span>
        </div>
      </template>
    </el-autocomplete>

    <el-button type="primary" @click="doSearchNow">
      <el-icon style="margin-right:4px"><Search /></el-icon>搜索
    </el-button>
    <el-button text @click="$emit('advanced')">高级搜索</el-button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, type PropType } from 'vue';
import * as ICONS from '@element-plus/icons-vue';
import { Search, Clock, Promotion, Close } from '@element-plus/icons-vue';
import type { SearchField } from '@/types';

const props = withDefaults(defineProps<{
  field?: string;
  modelValue?: string;
  history?: string[];
  suggestions?: Array<{ value: string; field?: string; type?: 'hist' | 'suggest' }>;
  fields?: SearchField[];
}>(), {
  field: 'code',
  modelValue: '',
  history: () => [],
  suggestions: () => [],
  fields: () => ([
    { key: 'code',      label: '番号 / VID', hint: '例如 SSNI-001', icon: 'CreditCard' },
    { key: 'title',     label: '标题',       hint: '中日英匹配',   icon: 'Document' },
    { key: 'actor',     label: '演员',       hint: '支持模糊名',   icon: 'User' },
    { key: 'director',  label: '导演',       hint: '导演名',       icon: 'EditPen' },
    { key: 'studio',    label: '制作组',     hint: '制作公司',     icon: 'OfficeBuilding' },
    { key: 'publisher', label: '发行商',     hint: '发行公司',     icon: 'Briefcase' },
    { key: 'label',     label: '标签',       hint: '自定义标签',   icon: 'CollectionTag' },
    { key: 'series',    label: '系列',       hint: '所属系列',     icon: 'Link' },
    { key: 'plot',      label: '剧情简介',   hint: '全文搜索',     icon: 'Reading' },
  ]) as SearchField[],
});

const emit = defineEmits<{
  'update:modelValue': [v: string];
  'update:field': [v: string];
  search: [field: string, kw: string];
  advanced: [];
}>();

const fieldKey = ref(props.field);
const keyword = ref(props.modelValue);

watch(() => props.field, v => fieldKey.value = v);
watch(() => props.modelValue, v => keyword.value = v);
watch(keyword, v => emit('update:modelValue', v));
watch(fieldKey, v => emit('update:field', v));

function clearKw(): void { keyword.value = ''; emit('search', fieldKey.value, ''); }
function doSearchNow(): void { emit('search', fieldKey.value, keyword.value.trim()); }
function onSelect(item: any): void { keyword.value = item.value; doSearchNow(); }

/* ---------- autocomplete 建议：history + suggestions 合成 ---------- */
const HIST: ReturnType<typeof defineHistory> = defineHistory();
function defineHistory() { return null as any; } // 占位避免未使用警告

function fetchSug(q: string, cb: (items: any[]) => void): void {
  const k = q.trim().toLowerCase();
  const arr: any[] = [];
  // 历史（按关键字过滤）
  for (const h of props.history) {
    if (arr.length >= 5) break;
    if (!k || h.toLowerCase().includes(k)) arr.push({ value: h, type: 'hist' as const });
  }
  // 预置建议
  for (const s of props.suggestions) {
    if (arr.length >= 10) break;
    if (!k || s.value.toLowerCase().includes(k)) arr.push({ ...s, type: s.type || 'suggest' });
  }
  cb(arr);
}
</script>

<style scoped>
.searchbar {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px;
  background: var(--window-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-wrap: wrap;
}
.field-select { width: 170px; flex-shrink: 0; }
.search-input { flex: 1; min-width: 280px; }
.fld-opt { display: flex; align-items: center; gap: 4px; width: 100%; }
.sug-row {
  display: flex; align-items: center; gap: 4px;
  padding: 2px 0;
  font-size: 13px;
}
.sug-kw { flex: 1; min-width: 0; color: var(--window-fg); }
.sug-field {
  font-size: 11px; color: var(--window-muted-fg);
  background: var(--el-color-info-light-8);
  padding: 1px 6px; border-radius: 999px;
}
</style>