<!--
  设置页 · 重命名
  【结构】规则卡片 + 模板卡片。
  模板卡里放了变量 chips 与「实时预览」：原来只有一个空输入框，
  填完不知道会生成什么文件名，只能拿真片子试一次才知道 —— 成本太高。
  预览直接复用主进程的 applyRenameTemplate()，所见即所得，不存在两套实现走样。
-->
<template>
  <div class="set-panel">
    <div class="set-head">
      <div>
        <h3 class="set-head-t">重命名</h3>
        <p class="set-head-d">批量重命名影片文件时的默认规则。</p>
      </div>
    </div>

    <!-- ===== 规则 ===== -->
    <section class="set-card">
      <div class="set-card-hd"><span class="set-card-t">规则</span></div>
      <div class="set-card-bd">
        <el-form :model="rn" label-width="var(--set-label-w)" class="set-form">
          <el-form-item label="去除标题空格"><el-switch v-model="rn.RemoveTitleSpace" /></el-form-item>
          <el-form-item label="添加重命名标签">
            <el-switch v-model="rn.AddRenameTag" />
            <span class="set-hint-inline">会在文件名前加上 <code>[Jvedio]</code> 前缀</span>
          </el-form-item>
          <el-form-item label="占位符（空值）">
            <el-input v-model="rn.DEFAULT_NULL_STRING" class="set-w-md" placeholder="NULL" />
          </el-form-item>
          <el-form-item label="字段分隔（外/内）">
            <div class="set-row">
              <el-input v-model="outSplit" class="set-w-xs" placeholder="外部，如 -" />
              <el-input v-model="inSplit" class="set-w-xs" placeholder="内部，如 _" />
            </div>
          </el-form-item>
        </el-form>
      </div>
    </section>

    <!-- ===== 命名模板 ===== -->
    <section class="set-card">
      <div class="set-card-hd">
        <span class="set-card-t">命名模板</span>
        <span class="set-card-d">点击变量可插入模板</span>
      </div>
      <div class="set-card-bd">
        <el-input
          ref="tplRef"
          v-model="rn.FormatString"
          placeholder="留空使用默认模板 {VID} - {Title}"
          @keydown.enter.prevent>
          <template #prepend>
            <span class="tpl-prepend">模板</span>
          </template>
        </el-input>

        <!-- 变量 chips：直接列出可用变量，省得去翻文档或记拼写 -->
        <div class="var-chips">
          <button
            v-for="v in RENAME_VARIABLES"
            :key="v"
            type="button"
            class="var-chip"
            :title="`插入 {${v}}`"
            @click="insertVar(v)">
            {{ v }}
          </button>
        </div>

        <!-- 实时预览：与主进程同一份实现，预览即最终结果 -->
        <div class="tpl-preview">
          <span class="tpl-preview-k">预览</span>
          <code class="tpl-preview-v">{{ preview }}</code>
          <span v-if="!rn.FormatString" class="tpl-preview-tip">当前使用默认模板</span>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  RENAME_VARIABLES, applyRenameTemplate, DEFAULT_RENAME_CONFIG,
} from '../../../electron/services/rename-service';
import type { RenameConfigDefaults } from '../../../electron/services/config-service';

const props = defineProps<{ rn: RenameConfigDefaults }>();
const rn = props.rn;

const tplRef = ref<any>(null);

// OutSplit / InSplit 允许为 null（未设置），表单需要 string
const outSplit = computed<string>({
  get: () => rn.OutSplit ?? '',
  set: (v: string) => { rn.OutSplit = v && v.trim() ? v : null; },
});
const inSplit = computed<string>({
  get: () => rn.InSplit ?? '',
  set: (v: string) => { rn.InSplit = v && v.trim() ? v : null; },
});

/** 预览用的样例数据：字段齐了才能看出模板真实长什么样 */
const SAMPLE: Record<string, any> = {
  Title: 'Sample Title', VID: 'ABC-123', Actor: ['演员甲', '演员乙'],
  VideoType: '无码', Year: '2024', Duration: '120', Country: '日本',
  Director: '监督名', Tag: ['标签'], Genre: ['剧情'], Label: ['厂牌'],
  Studio: 'Studio', Rating: '8.5', ReleaseDate: '2024-01-01',
};

const preview = computed(() => applyRenameTemplate({
  RemoveTitleSpace: rn.RemoveTitleSpace,
  AddRenameTag: rn.AddRenameTag,
  OutSplit: rn.OutSplit ?? '[null]',
  InSplit: rn.InSplit ?? '[null]',
  FormatString: rn.FormatString || DEFAULT_RENAME_CONFIG.FormatString,
  InfoSep: (rn as any).InfoSep ?? DEFAULT_RENAME_CONFIG.InfoSep,
  GenreActorSep: (rn as any).GenreActorSep ?? DEFAULT_RENAME_CONFIG.GenreActorSep,
}, SAMPLE));

/** 点击变量 chip：追加到模板末尾并聚焦输入框（不用碰光标 API，行为可预期） */
function insertVar(v: string): void {
  rn.FormatString = `${rn.FormatString || ''}{${v}}`;
  try { tplRef.value?.focus?.(); } catch { /* ignore */ }
}
</script>

<style scoped>
/* 前缀标签：输入框自带一段说明，不必再在上方单独摆一行 label */
.tpl-prepend { font-size: var(--fs-sm); color: var(--window-muted-fg); }

.var-chips { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-3); }
.var-chip {
  padding: 2px var(--sp-2);
  font-size: var(--fs-xs);
  font-family: Consolas, Menlo, monospace;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-full);
  background: transparent;
  color: var(--window-sub-fg);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.var-chip:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.var-chip:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }

/* 预览条：等宽字体 + 可换行，长模板也能看全 */
.tpl-preview {
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  margin-top: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border: 1px dashed var(--divider-color);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--window-fg) 4%, transparent);
}
.tpl-preview-k {
  flex: 0 0 auto;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.tpl-preview-v {
  flex: 1 1 auto;
  min-width: 0;
  font-family: Consolas, Menlo, monospace;
  font-size: var(--fs-sm);
  color: var(--el-color-primary);
  word-break: break-all;
  line-height: var(--lh-normal);
}
.tpl-preview-tip { flex: 0 0 auto; font-size: var(--fs-xs); color: var(--window-muted-fg); }
</style>
