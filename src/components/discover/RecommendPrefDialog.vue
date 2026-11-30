<!-- 猜你喜欢 · 偏好设置 / 画像可见性 -->
<template>
  <el-dialog
    :model-value="visible"
    width="min(780px, 92vw)"
    top="7vh"
    class="pref-dialog"
    destroy-on-close
    @update:model-value="emit('close')">
    <template #header>
      <div class="pref-header">
        <span class="pref-header-icon"><el-icon :size="18"><MagicStick /></el-icon></span>
        <div class="pref-header-text">
          <h3>偏好设置</h3>
          <p>显式偏好优先于自动画像，所有数据只保存在本机</p>
        </div>
      </div>
    </template>

    <div class="pref-body">
      <!-- 当前画像：亲和度可视化 + 来源标签 + 精确操作 -->
      <section class="pref-section">
        <div class="pref-section-head">
          <h4 class="pref-h4">当前画像</h4>
          <span class="pref-counter">按影响排序 · {{ profile?.features.length || 0 }} 项</span>
        </div>
        <!-- 算法健康度（v1.9 转化率归因）：让「越用越好」可感知可度量 -->
        <div v-if="profile?.health" class="pref-health" role="status">
          近 30 天：曝光 {{ profile.health.exposureCount30d }} 部 · 曝光后打开
          {{ profile.health.clickedCount30d }} 部<template v-if="profile.health.exposureCount30d > 0">（约
          {{ Math.round(profile.health.browseRate30d * 100) }}%）</template> · 负反馈 {{ profile.health.dislikedCount }} 条
        </div>
        <div v-if="profile?.features.length" class="pref-list">
          <div v-for="f in profile.features" :key="f.key" class="pref-row">
            <div class="pref-row-main">
              <div class="pref-row-top">
                <span class="pref-name">{{ f.name }}</span>
                <span class="pref-group">{{ f.label }}</span>
              </div>
              <div class="pref-affinity">
                <div class="pref-affinity-track" aria-hidden="true">
                  <span class="pref-affinity-pivot"></span>
                  <span
                    class="pref-affinity-fill"
                    :class="f.affinity >= 0 ? 'pos' : 'neg'"
                    :style="affinityStyle(f.affinity)"></span>
                </div>
                <span class="pref-affinity-val ds-num">{{ f.affinity >= 0 ? '+' : '' }}{{ f.affinity.toFixed(2) }}</span>
              </div>
              <div class="pref-meta">
                <span>依据 {{ f.confidence.toFixed(2) }}</span>
                <template v-if="f.sourceCount"><span>·</span><span>{{ f.sourceCount }} 部影片</span></template>
                <span v-if="f.inferred" class="pref-source">推断</span>
                <span v-for="k in f.sourceKinds" :key="k" class="pref-source">{{ sourceLabel(k) }}</span>
                <span v-if="f.explicit" class="pref-explicit">显式</span>
                <span v-if="watchText(f.lastWatchAtMs)" class="pref-watch">{{ watchText(f.lastWatchAtMs!) }}</span>
              </div>
            </div>
            <div class="pref-ops">
              <el-button size="small" :type="f.explicit && f.affinity > 0 ? 'primary' : ''" @click="set(f, 1)">喜欢</el-button>
              <el-button size="small" :type="f.explicit && f.affinity < 0 ? 'danger' : ''" @click="set(f, -1)">减少</el-button>
              <el-button v-if="f.explicit" size="small" text @click="set(f, 0)">移除</el-button>
            </div>
          </div>
        </div>
        <p v-else class="pref-empty">暂无可解释画像。设置正向偏好，或给影片评分、收藏、完整观看后再来看。</p>
      </section>

      <!-- 从影片库添加：搜索 + 库中计数 -->
      <section class="pref-section">
        <div class="pref-section-head">
          <h4 class="pref-h4">从影片库添加偏好</h4>
          <span class="pref-counter">{{ profile?.options.length || 0 }} 个可选特征</span>
        </div>
        <el-input v-model="keyword" size="small" clearable placeholder="搜索类型 / 演员 / 片商 / 系列 / 导演">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <div class="pref-list pref-options">
          <div v-for="o in filteredOptions" :key="o.key" class="pref-row">
            <div class="pref-row-main">
              <div class="pref-row-top">
                <span class="pref-name">{{ o.name }}</span>
                <span class="pref-group">{{ o.label }}</span>
              </div>
              <div class="pref-meta">
                <span>库中 {{ o.count }} 部</span>
                <template v-if="o.affinity !== undefined">
                  <span>·</span>
                  <span>画像 {{ o.affinity >= 0 ? '+' : '' }}{{ o.affinity.toFixed(2) }}</span>
                </template>
              </div>
            </div>
            <div class="pref-ops">
              <el-button size="small" :type="o.value === 1 ? 'primary' : ''" @click="set(o, 1)">喜欢</el-button>
              <el-button size="small" :type="o.value === -1 ? 'danger' : ''" @click="set(o, -1)">减少</el-button>
              <el-button v-if="o.value !== 0" size="small" text @click="set(o, 0)">移除</el-button>
            </div>
          </div>
          <p v-if="!filteredOptions.length" class="pref-empty">没有匹配的特征。</p>
        </div>
      </section>

      <!-- 危险区：仅清本功能数据，明确不触碰的邻域 -->
      <section class="pref-danger">
        <div class="pref-danger-icon"><el-icon :size="16"><Delete /></el-icon></div>
        <div class="pref-danger-body">
          <h4 class="pref-h4">清除本功能记录</h4>
          <p class="pref-sub">只清除显式偏好、不感兴趣反馈与曝光记录；不会修改评分、收藏、观看历史、影片资料或文件。</p>
        </div>
        <el-button size="small" type="danger" plain @click="onClear">清除</el-button>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Delete, MagicStick, Search } from '@element-plus/icons-vue';
import { useRecommendStore } from '@/stores/recommend.store';
import type { RecommendFeatureOptionDTO, RecommendProfileDTO, RecommendSignalSource } from '@/types/recommend';

const props = defineProps<{ visible: boolean; dbId: number }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'changed'): void;
}>();

const store = useRecommendStore();
const profile = ref<RecommendProfileDTO | null>(null);
const keyword = ref('');

const LABELS: Record<RecommendSignalSource, string> = {
  favorite: '收藏', rating: '评分', watch: '高完成度观看', browse: '详情浏览',
};
function sourceLabel(k: RecommendSignalSource): string { return LABELS[k] || k; }
/** 亲和条从中点向两侧生长：正值向右绿、负值向左红，宽度封顶 50% */
function affinityStyle(a: number): Record<string, string> {
  const w = `${Math.min(50, Math.abs(a) * 50)}%`;
  return a >= 0 ? { left: '50%', width: w } : { right: '50%', width: w };
}
/** PRD 6.3：观看派生画像显示最近观看时间与 180 天半衰期状态 */
function watchText(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  const when = `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
  return `最近观看 ${when}（${days === 0 ? '今天' : `${days} 天前`}，按 180 天半衰期衰减）`;
}

const filteredOptions = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const list = profile.value?.options || [];
  const matched = kw ? list.filter(o => o.name.toLowerCase().includes(kw) || o.label.includes(kw)) : list;
  return matched.slice(0, 120);
});

watch(() => props.visible, async v => {
  if (v) await reload();
});

async function reload(): Promise<void> {
  profile.value = await store.profile(props.dbId);
}

type PrefRow = Pick<RecommendFeatureOptionDTO, 'key' | 'group' | 'name'>;

async function set(row: PrefRow, value: 1 | -1 | 0): Promise<void> {
  const r = await store.setPref({ dbId: props.dbId, key: row.key, group: row.group, name: row.name, value });
  if (!r.ok) {
    ElMessage.error(`保存失败：${r.error || '未知错误'}`);
    return;
  }
  await reload();
  emit('changed');
  ElMessage.success(value === 0 ? '已移除显式偏好' : value > 0 ? '已设为喜欢' : '已设为减少');
}

async function onClear(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认清除「猜你喜欢」的显式偏好、不感兴趣与曝光记录？此操作不可撤销。', '请确认', {
      type: 'warning',
      confirmButtonText: '确认清除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  const ok = await store.clear(props.dbId);
  if (ok) {
    await reload();
    emit('changed');
    ElMessage.success('已清除猜你喜欢记录');
  } else {
    ElMessage.error('清除失败，请重试');
  }
}
</script>

<style scoped>
.pref-header { display: flex; align-items: center; gap: var(--sp-3); }
.pref-header-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  color: var(--el-color-primary);
  flex: 0 0 auto;
}
.pref-header-text { display: flex; flex-direction: column; gap: 2px; }
.pref-header-text h3 { margin: 0; font-size: var(--fs-lg); font-weight: var(--fw-semibold); letter-spacing: var(--ls-snug); }
.pref-header-text p { margin: 0; font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.pref-body { display: flex; flex-direction: column; gap: var(--sp-5); }
.pref-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--sp-2); margin-bottom: var(--sp-2); }
.pref-h4 { margin: 0; font-size: var(--fs-md); font-weight: var(--fw-semibold); color: var(--el-text-color-primary); }
.pref-counter { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.pref-health {
  margin: 0 0 var(--sp-2);
  padding: var(--sp-1) var(--sp-2);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--el-color-primary) 6%, transparent);
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

.pref-list {
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--card-bg) 60%, transparent);
}
.pref-options { max-height: 240px; }
.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--divider-color);
  transition: background var(--dur-fast) var(--ease-standard);
}
.pref-row:last-child { border-bottom: 0; }
.pref-row:hover { background: var(--sidebar-hover-bg); }
.pref-row-main { display: flex; flex-direction: column; gap: 5px; min-width: 0; flex: 1 1 auto; }
.pref-row-top { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.pref-name { font-size: var(--fs-sm); color: var(--window-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pref-group { font-size: var(--fs-2xs); color: var(--window-muted-fg); flex: 0 0 auto; }

/* 亲和度：中点分界，正负双向生长 */
.pref-affinity { display: flex; align-items: center; gap: var(--sp-2); }
.pref-affinity-track {
  position: relative;
  width: 120px;
  height: 4px;
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--window-fg) 9%, var(--card-bg));
  flex: 0 0 auto;
}
.pref-affinity-pivot {
  position: absolute;
  left: 50%;
  top: -2px;
  width: 1px;
  height: 8px;
  background: var(--window-muted-fg);
  opacity: .5;
}
.pref-affinity-fill { position: absolute; top: 0; height: 100%; border-radius: var(--r-full); }
.pref-affinity-fill.pos { background: var(--el-color-success); }
.pref-affinity-fill.neg { background: var(--el-color-danger); }
.pref-affinity-val { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.pref-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.pref-source, .pref-explicit, .pref-watch {
  padding: 0 5px;
  border-radius: var(--r-full);
  background: var(--chip-default-bg);
  line-height: 15px;
}
.pref-source { color: var(--fg-info); }
.pref-explicit { color: var(--el-color-primary); }
.pref-watch { color: var(--fg-warning); }

.pref-ops { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.pref-empty { margin: 0; padding: var(--sp-4); font-size: var(--fs-xs); color: var(--window-muted-fg); text-align: center; }

/* 危险区：淡红卡片，三栏（图标 / 说明 / 操作） */
.pref-danger {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 28%, var(--divider-color));
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--el-color-danger) 6%, transparent);
}
.pref-danger-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--el-color-danger) 16%, transparent);
  color: var(--el-color-danger);
  flex: 0 0 auto;
}
.pref-danger-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1 1 auto; }
.pref-danger-body .pref-h4 { color: var(--fg-danger); }
.pref-sub { margin: 0; font-size: var(--fs-2xs); color: var(--window-muted-fg); line-height: var(--lh-snug); }
</style>
