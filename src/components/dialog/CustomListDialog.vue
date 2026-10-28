<!--
  自定义清单管理对话框 CustomListDialog.vue

  【为什么要有它】
  之前「加入清单」是一条单行输入 → 写库 → 完事。写完就再也找不到入口：
  侧栏没有清单项、列表没有筛选条件、卡片上也没有任何标记 ——
  用户根本不知道「刚加进去的是哪个清单」，更看不回来。

  这里把它做成一份可回显、可修改的清单面板：
    - 已有清单带勾选（勾选态来自 video:listsOf，真实反映这部片在哪些清单里）
    - 可就地新建清单
    - 取消勾选 = 移出清单
  保存后抛 done 事件，由父级刷新侧栏清单组与计数。
-->
<template>
  <!-- 【性能】这个对话框挂在 VideoCard 里，而卡片可能有上千张。
       el-dialog 的遮罩层是 v-show 渲染的 —— 不延迟挂载就等于给每张卡片
       预先建一套遮罩 + Teleport 节点，列表一大直接拖垮渲染。
       首次 open() 才真正创建。 -->
  <el-dialog
    v-if="mounted"
    v-model="visible"
    width="440px"
    :close-on-click-modal="false"
    class="cl-dialog"
    :title="titleText">
    <div class="cl-body">
      <p v-if="subtitle" class="cl-sub">{{ subtitle }}</p>

      <!-- 已有清单 -->
      <div v-if="lists.length" class="cl-list">
        <label
          v-for="l in lists"
          :key="l.name"
          class="cl-item"
          :class="{ on: picked.has(l.name) }">
          <input
            type="checkbox"
            class="cl-box"
            :checked="picked.has(l.name)"
            @change="toggle(l.name, ($event.target as HTMLInputElement).checked)" />
          <span class="cl-name text-ellipsis">{{ l.name }}</span>
          <span class="cl-count ds-num">{{ l.count }}</span>
        </label>
      </div>
      <p v-else class="cl-empty">还没有任何清单，先在下面新建一个</p>

      <!-- 新建 -->
      <div class="cl-new">
        <el-input
          v-model="newName"
          size="default"
          maxlength="24"
          placeholder="新清单名称，如：想看"
          @keydown.enter="addNew">
          <template #prefix><el-icon><Plus /></el-icon></template>
        </el-input>
        <el-button :disabled="!newName.trim()" @click="addNew">新建</el-button>
      </div>

      <p class="cl-hint">
        <el-icon><InfoFilled /></el-icon>
        <span>勾上即加入、取消勾选即移出；清单会作为导航项出现在左侧「我的清单」。</span>
      </p>
    </div>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!dirty" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { Plus, InfoFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useAppStore } from '@/stores/app.store';

const emit = defineEmits<{ done: [] }>();
defineExpose({ open });

const { api, hasApi } = useApi();
const appStore = useAppStore();

const visible = ref(false);
/** 首次打开后才创建对话框 DOM（见模板注释：避免每张卡片各建一套遮罩） */
const mounted = ref(false);
const saving = ref(false);
const dataId = ref(0);
const subtitle = ref('');
/** 库内全部清单（名称 + 影片数） */
const lists = ref<{ name: string; count: number }[]>([]);
/** 这部影片当前所在的清单（来自 listsOf） */
const origin = ref<Set<string>>(new Set());
/** 面板上的勾选态 */
const picked = ref<Set<string>>(new Set());
const newName = ref('');

const titleText = computed(() => '管理清单');
const dirty = computed(() => {
  if (picked.value.size !== origin.value.size) return true;
  for (const n of picked.value) if (!origin.value.has(n)) return true;
  return false;
});

watch(visible, v => { if (!v) newName.value = ''; });

async function open(payload: { dataId: number; title?: string }): Promise<void> {
  dataId.value = Number(payload?.dataId || 0);
  subtitle.value = payload?.title || '';
  if (!dataId.value) { ElMessage.warning('无法识别该影片'); return; }
  mounted.value = true;
  // 等 v-if 把对话框挂出来再置可见，否则首帧没有过渡、且焦点会落空
  await nextTick();
  visible.value = true;
  picked.value = new Set();
  origin.value = new Set();
  lists.value = [];
  await load();
}

async function load(): Promise<void> {
  if (!hasApi || !api?.video) return;
  const dbId = appStore.currentDbId;
  // 静默读取：清单读不到就按「空清单」渲染，不该因为读失败弹一条错把弹窗盖住
  const [all, mine] = await Promise.all([
    runActionData(() => api.video.listLists({ dbId }), { silent: true }),
    runActionData(() => api.video.listsOf(String(dataId.value)), { silent: true }),
  ]);
  if (Array.isArray(all)) lists.value = all;
  if (Array.isArray(mine)) {
    origin.value = new Set(mine.map(String));
    picked.value = new Set(origin.value);
  }
}

function toggle(name: string, on: boolean): void {
  const next = new Set(picked.value);
  if (on) next.add(name); else next.delete(name);
  picked.value = next;
}

/** 新建：立刻写库（清单是全局的，不必等保存），并默认勾上 */
async function addNew(): Promise<void> {
  const n = newName.value.trim();
  if (!n) return;
  if (lists.value.some(l => l.name === n)) { picked.value = new Set(picked.value).add(n); newName.value = ''; return; }
  if (!hasApi || !api?.video?.addToList) { ElMessage.info('当前环境不支持'); return; }
  const r = await runAction(() => api.video.addToList(String(dataId.value), n), {
    label: '新建清单', success: `已新建清单「${n}」`,
  });
  if (!r.ok) return;
  lists.value = [...lists.value, { name: n, count: 1 }];
  const next = new Set(picked.value); next.add(n);
  picked.value = next; origin.value = new Set(next);
  newName.value = '';
  emit('done');
}

async function save(): Promise<void> {
  if (!hasApi || !api?.video) { visible.value = false; return; }
  saving.value = true;
  const toAdd = [...picked.value].filter(n => !origin.value.has(n));
  const toDel = [...origin.value].filter(n => !picked.value.has(n));
  // 逐个提交并判 ok：原实现完全不判成败，加入/移出失败会被静默吞掉，
  // 表现为「勾了、保存了，下次打开还是没在清单里」。失败即中止并保留弹窗，
  // 让用户看到是哪一项没成功，而不是关掉弹窗假装成功。
  let allOk = true;
  for (const n of toAdd) {
    const r = await runAction(() => api.video.addToList(String(dataId.value), n), {
      error: (m) => `加入清单「${n}」失败：${m}`,
    });
    if (!r.ok) { allOk = false; break; }
  }
  if (allOk) {
    for (const n of toDel) {
      const r = await runAction(() => api.video.removeFromList(String(dataId.value), n), {
        error: (m) => `移出清单「${n}」失败：${m}`,
      });
      if (!r.ok) { allOk = false; break; }
    }
  }
  saving.value = false;
  if (!allOk) return;

  const parts: string[] = [];
  if (toAdd.length) parts.push(`加入 ${toAdd.length} 个`);
  if (toDel.length) parts.push(`移出 ${toDel.length} 个`);
  ElMessage.success(parts.length ? `已更新：${parts.join('、')}` : '没有变化');
  origin.value = new Set(picked.value);
  emit('done');
  visible.value = false;
}

function close(): void { visible.value = false; }
</script>

<style scoped>
.cl-body { display: flex; flex-direction: column; gap: var(--sp-3); }
.cl-sub {
  margin: 0;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cl-list {
  display: flex;
  flex-direction: column;
  gap: var(--sp-1);
  max-height: 260px;
  overflow: auto;
  padding: 2px;
}
/* 清单项：左侧圆角块 + 勾选态主色浅底，取消勾选即移出，语义直接写在控件上 */
.cl-item {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}
.cl-item:hover { background: var(--sidebar-hover-bg); }
.cl-item.on {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
}
.cl-box { width: 15px; height: 15px; flex-shrink: 0; accent-color: var(--el-color-primary); cursor: pointer; }
.cl-name {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-base);
  color: var(--window-fg);
  font-weight: var(--fw-medium);
}
.cl-count {
  flex-shrink: 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  border-radius: var(--r-full);
  background: var(--chip-default-bg);
}
.cl-empty {
  margin: 0;
  padding: var(--sp-6) 0;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
  border: 1px dashed var(--divider-color);
  border-radius: var(--r-md);
}
.cl-new { display: flex; gap: var(--sp-2); }
.cl-new .el-input { flex: 1; }
.cl-hint {
  display: flex;
  align-items: flex-start;
  gap: var(--sp-2);
  margin: 0;
  font-size: var(--fs-xs);
  line-height: var(--lh-normal);
  color: var(--window-muted-fg);
}
.cl-hint .el-icon { margin-top: 2px; flex-shrink: 0; }
</style>
