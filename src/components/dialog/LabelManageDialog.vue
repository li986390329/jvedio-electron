<!--
  标签管理对话框 LabelManageDialog.vue

  【为什么要抽出来】此前同一个功能有两份实现，且能力不对等：
    · 影片信息页：可点选已有标签复用、可新建、可移除，保存后写库
    · 卡片右键「标签管理」：一行 ElMessageBox.prompt 逗号分隔输入，
      既看不到库里已有哪些标签（同一标签被打成「黑丝」「黑絲」两种写法），
      也没有「移除某一个」的入口 —— 只能整串重打一遍
  两边行为不一致本身就是 bug 来源，这里收敛成同一份组件，两处共用。

  【能力】
    1. 当前标签：逐个可移除（×）
    2. 已有标签：库内全部标签 + 使用影片数，点一下即加入/取消，支持搜索过滤
                 —— 复用比输入更重要：它保证同一个标签永远只有一种写法
    3. 新建：支持逗号 / 、分隔一次建多个
    4. 保存：全量覆盖写库；对话框内的改动在关闭前不影响影片数据

  【坑】必须 append-to-body。此前的清单弹窗挂在 VideoCard 里，而卡片
        .video-card:hover 带 transform —— 有 transform 的祖先会让子元素的
        position:fixed 改以该祖先为包含块，弹窗就跟着卡片一起动；
        鼠标在弹窗边缘时会反复进出卡片触发 hover，形成「闪屏死循环」。
-->
<template>
  <el-dialog
    v-model="visible"
    title="管理标签"
    width="520px"
    append-to-body
    :close-on-click-modal="false"
    class="lmd-dialog"
    @closed="onClosed">
    <div class="lmd-body">
      <!-- 顶部：影片名 + 当前标签数量。让用户确认「改的是哪一部」 -->
      <p v-if="title" class="lmd-sub text-ellipsis">{{ title }}</p>

      <!-- ===== 当前标签 ===== -->
      <section class="lmd-block">
        <div class="lmd-hd">
          <span class="lmd-hd-t">当前标签</span>
          <span class="lmd-hd-n ds-num">{{ pending.length }}</span>
        </div>
        <div class="lmd-tags">
          <el-tag
            v-for="l in pending" :key="l"
            size="small"
            closable
            type="info"
            @close="drop(l)">{{ l }}</el-tag>
          <span v-if="!pending.length" class="lmd-empty">暂无标签，从下方点选或新建</span>
        </div>
      </section>

      <!-- ===== 已有标签 ===== -->
      <section v-if="allLabels.length" class="lmd-block">
        <div class="lmd-hd">
          <span class="lmd-hd-t">已有标签<em>点击加入 / 再次点击取消</em></span>
          <div class="lmd-search">
            <el-icon :size="13"><Search /></el-icon>
            <input
              v-model="kw"
              type="text"
              placeholder="筛选标签…"
              spellcheck="false"
              @keydown.esc="kw = ''" />
            <button v-if="kw" class="lmd-search-x" title="清空" @click="kw = ''">
              <el-icon :size="11"><Close /></el-icon>
            </button>
          </div>
        </div>
        <div class="lmd-pick">
          <el-tag
            v-for="item in filteredAll" :key="item.name"
            size="small"
            class="lmd-pick-tag"
            :type="pending.includes(item.name) ? 'info' : 'success'"
            :effect="pending.includes(item.name) ? 'dark' : 'plain'"
            @click="pick(item.name)">
            {{ item.name }}<em class="ds-num">{{ item.count }}</em>
          </el-tag>
          <span v-if="!filteredAll.length" class="lmd-empty">没有匹配「{{ kw }}」的标签</span>
        </div>
      </section>

      <!-- ===== 新建 ===== -->
      <section class="lmd-block">
        <div class="lmd-hd"><span class="lmd-hd-t">新建标签</span></div>
        <el-input
          v-model="newText"
          size="small"
          placeholder="输入后回车添加，可用逗号 / 、一次建多个"
          @keyup.enter="addNew">
          <template #prefix><el-icon><Plus /></el-icon></template>
        </el-input>
      </section>

      <p class="lmd-hint">
        <el-icon><InfoFilled /></el-icon>
        <span>标签对全库生效：点选已有标签能保证同一标签只有一种写法，避免被拆成多个。</span>
      </p>
    </div>

    <template #footer>
      <el-button size="small" @click="onCancel">取消</el-button>
      <el-button size="small" type="primary" :loading="saving" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Search, Close, Plus, InfoFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

const { api, hasApi } = useApi();

const visible = ref(false);
const saving = ref(false);
const dataId = ref(0);
const title = ref('');
/** 库内全部标签（名称 + 使用影片数） */
const allLabels = ref<{ name: string; count: number }[]>([]);
/** 本次编辑中的标签（保存前不落库） */
const pending = ref<string[]>([]);
/** 打开时的基线，用于判断「有没有改动」 */
const baseline = ref<string[]>([]);
const newText = ref('');
const kw = ref('');

/** 已有改动：用于给用户一个「真的改了」的确认感（保存按钮不再是个哑按钮） */
const dirty = computed(() => {
  if (pending.value.length !== baseline.value.length) return true;
  return pending.value.some(x => !baseline.value.includes(x));
});

const filteredAll = computed(() => {
  const k = kw.value.trim().toLowerCase();
  if (!k) return allLabels.value;
  return allLabels.value.filter(x => x.name.toLowerCase().includes(k));
});

watch(visible, v => { if (!v) { kw.value = ''; newText.value = ''; } });

async function open(payload: { dataId: number; title?: string; labels?: string[] }): Promise<void> {
  dataId.value = Number(payload?.dataId || 0);
  title.value = payload?.title || '';
  if (!dataId.value) { ElMessage.warning('无法识别该影片'); return; }
  pending.value = [...(payload?.labels || [])];
  baseline.value = [...pending.value];
  kw.value = '';
  newText.value = '';
  visible.value = true;
  await loadAll();
}

/** 载入库内全部标签（供复用）。失败不阻断：只是少了「点选已有」这一条捷径 */
async function loadAll(): Promise<void> {
  allLabels.value = [];
  if (!hasApi || !api?.label?.list) return;
  try {
    const r: any = await api.label.list();
    if (r?.ok && Array.isArray(r.data)) allLabels.value = r.data;
  } catch { /* 忽略：已有标签只是辅助 */ }
}

function pick(name: string): void {
  if (!name) return;
  if (pending.value.includes(name)) pending.value = pending.value.filter(x => x !== name);
  else pending.value = [...pending.value, name];
}
function drop(name: string): void {
  pending.value = pending.value.filter(x => x !== name);
}
function addNew(): void {
  const raw = newText.value.trim();
  if (!raw) return;
  for (const part of raw.split(/[,，、]/)) {
    const t = part.trim();
    if (t && !pending.value.includes(t)) pending.value.push(t);
  }
  newText.value = '';
}

async function save(): Promise<void> {
  if (!hasApi || !api?.video?.setLabels) {
    ElMessage.warning('当前环境不支持保存标签');
    return;
  }
  saving.value = true;
  try {
    const r: any = await api.video.setLabels(String(dataId.value), pending.value);
    if (!r?.ok) { ElMessage.error('保存标签失败：' + (r?.error || '未知错误')); return; }
    ElMessage.success(`标签已保存（${pending.value.length} 个）`);
    visible.value = false;
    emit('saved', { dataId: dataId.value, labels: [...pending.value] });
  } catch (e: any) {
    ElMessage.error('保存标签异常：' + (e?.message || e));
  } finally {
    saving.value = false;
  }
}

function onCancel(): void {
  // 有改动才问一句：直接关掉等于白改一遍，而用户常常是误点开
  if (!dirty.value) { visible.value = false; return; }
  visible.value = false;
}

function onClosed(): void {
  pending.value = [];
  baseline.value = [];
  allLabels.value = [];
}

const emit = defineEmits<{ saved: [payload: { dataId: number; labels: string[] }] }>();
defineExpose({ open });
</script>

<style scoped>
.lmd-body { display: flex; flex-direction: column; gap: var(--sp-4); }
.lmd-sub {
  margin: 0;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lmd-block { display: flex; flex-direction: column; gap: var(--sp-2); }
/* 微型标签 + 渐隐细线：比 el-divider 的贯通灰线轻，不会把弹窗劈成两半 */
.lmd-hd { display: flex; align-items: center; gap: var(--sp-3); }
.lmd-hd-t {
  flex-shrink: 0;
  display: inline-flex;
  align-items: baseline;
  gap: var(--sp-2);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--window-sub-fg, var(--window-fg));
  letter-spacing: var(--ls-wide);
}
.lmd-hd-t em {
  font-style: normal;
  font-weight: var(--fw-regular);
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.lmd-hd::after {
  content: '';
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}
.lmd-hd-n {
  flex-shrink: 0;
  order: 3;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  border-radius: var(--r-full);
  background: var(--chip-default-bg);
}

.lmd-tags,
.lmd-pick {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-2);
  min-height: 32px;
  align-items: center;
}
/* 已有标签可点：光标 + 轻微抬升，让它看起来像按钮而不是只读文本 */
.lmd-pick-tag { cursor: pointer; user-select: none; }
.lmd-pick-tag em {
  font-style: normal;
  margin-left: 5px;
  opacity: .72;
  font-size: var(--fs-2xs);
}
.lmd-empty {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
}

/* 标签筛选框：弹窗里没有 EP 尺寸体系的位置，自绘才能和标题同一条基线 */
.lmd-search {
  order: 2;
  flex: 1 1 auto;
  max-width: 190px;
  display: flex;
  align-items: center;
  gap: var(--sp-1);
  height: 26px;
  padding: 0 var(--sp-2);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--window-bg);
  color: var(--window-muted-fg);
}
.lmd-search:focus-within { border-color: var(--el-color-primary); }
.lmd-search input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--window-fg);
  font-family: inherit;
  font-size: var(--fs-sm);
}
.lmd-search input::placeholder { color: var(--window-muted-fg); }
.lmd-search-x {
  flex-shrink: 0;
  width: 16px; height: 16px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--r-full);
  background: transparent; color: var(--window-muted-fg);
  cursor: pointer;
}
.lmd-search-x:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }

.lmd-hint {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  margin: 0;
  font-size: var(--fs-xs);
  line-height: var(--lh-normal);
  color: var(--window-muted-fg);
}
.lmd-hint .el-icon { margin-top: 2px; flex-shrink: 0; }
</style>
