<!--
  视频网格/列表视图容器 VideoGrid.vue
  02-主界面重构.md §B7
  支持：网格/紧凑网格/列表/时间线 四种视图；编辑态多选；空状态；响应式列数
-->
<template>
  <div class="video-grid-container" :class="['view-' + viewMode]">
  <!-- 批量操作条：进入选择模式即常驻，实时显示选中数与批量入口 -->
  <div v-if="isEdit" class="edit-banner">
    <el-icon :size="16"><EditPen /></el-icon>
    <span class="sel-count">已选 <b>{{ selection.count }}</b> 项</span>
    <el-divider direction="vertical" />
    <el-button size="small" text @click="onSelectAll">全选本页</el-button>
    <el-button size="small" text @click="onInvert">反选本页</el-button>
    <el-button size="small" text @click="onSelectUnsynced">
      <el-icon style="margin-right:3px"><MagicStick /></el-icon>选择未同步
    </el-button>
    <el-button size="small" text @click="onClearSel">清空选择</el-button>

    <div class="banner-spacer" />

    <el-button size="small" type="success" plain :disabled="!selection.count" @click="$emit('edit-action', 'sync')">
      <el-icon style="margin-right:4px"><Refresh /></el-icon>批量同步
    </el-button>
    <el-button size="small" type="primary" plain :disabled="!selection.count" @click="$emit('edit-action', 'tag')">
      <el-icon style="margin-right:4px"><PriceTag /></el-icon>批量打标
    </el-button>
    <el-button size="small" plain :disabled="!selection.count" @click="$emit('edit-action', 'fav')">
      <el-icon style="margin-right:4px"><Star /></el-icon>批量收藏
    </el-button>
    <el-button size="small" type="warning" plain :disabled="!selection.count" @click="$emit('edit-action', 'move')">移动到</el-button>
    <el-button size="small" type="danger"  plain :disabled="!selection.count" @click="$emit('edit-action', 'delete')">
      <el-icon style="margin-right:4px"><Delete /></el-icon>删除
    </el-button>
  </div>

    <!-- 主体：网格/紧凑/列表 -->
    <div v-if="list.length"
      class="grid-inner"
      :class="{
        'view-grid': viewMode==='grid',
        'compact':    viewMode==='compact-grid',
        'list-mode':  viewMode==='list',
        'view-timeline': viewMode==='timeline'
      }">

      <!-- 网格 / 紧凑网格 -->
      <VideoCard
        v-if="viewMode === 'grid' || viewMode === 'compact-grid'"
        v-for="(it, idx) in list"
        :key="it.Id"
        :video="it"
        :radius="cardRadius"
        :aspect="aspect"
        :blur-nude="blurNude"
        :is-edit="isEdit"
        :checked="selection.isSelected(it.Id)"
        :index="idx"
        @click="onCardClick(it)"
        @open-detail="$emit('open-detail', $event)"
        @play="$emit('play', $event)"
        @favorite="(vid:number, isFav:boolean) => $emit('favorite', vid, isFav)"
        @toggle-edit="onToggleEdit"
        @ctx-compress="onCtxCompress"
        @ctx-ff-screenshot="onCtxFfScreenshot"
        @ctx-ff-gif="onCtxFfGif"
        @ctx-ff-media-info="onCtxFfMediaInfo"
        @scraped="(id:number) => $emit('scraped', id)" />

      <!-- 列表视图 -->
      <div v-if="viewMode==='list'" class="list-table">
        <div class="list-header">
          <span class="col-check">
            <el-checkbox v-if="isEdit" v-model="allChecked" size="small" :indeterminate="partChecked" @change="checkAll" />
          </span>
          <span class="col-cover">封面</span>
          <span class="col-code">编号</span>
          <span class="col-title">标题</span>
          <span class="col-star">演员</span>
          <span class="col-rate">评分</span>
          <span class="col-release">发行日期</span>
          <span class="col-fav">收藏</span>
          <span class="col-watched">已看</span>
        </div>
        <el-scrollbar class="list-body">
          <div v-for="(it, idx) in list" :key="it.Id"
            class="list-row"
            :class="{ checked: selection.isSelected(it.Id) }"
            @click="onCardClick(it)"
            @dblclick="$emit('open-detail', it)">
            <span class="col-check">
              <el-checkbox
                v-if="isEdit"
                :model-value="selection.isSelected(it.Id)"
                size="small"
                @change.stop="onToggleEdit(it.Id, !selection.isSelected(it.Id), { index: idx, shift: ($event as any)?.shiftKey })" />
            </span>
            <span class="col-cover">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" loading="lazy" class="mini-cover" />
              <el-icon v-else color="var(--window-muted-fg)"><VideoCamera /></el-icon>
            </span>
            <span class="col-code vid-cell">{{ it.Code }}</span>
            <span class="col-title text-ellipsis" :title="titleOf(it)">{{ titleOf(it) }}</span>
            <span class="col-star text-ellipsis">{{ it.ActorList.join(', ') }}</span>
            <span class="col-rate">
              <el-rate v-model="it.Rating" disabled size="small" :max="5" />
            </span>
            <span class="col-release">{{ formatDate(it.ReleaseDate) }}</span>
            <span class="col-fav">
              <el-icon v-if="it.IsFavorite" :color="'var(--jvedio-star-color)'"><Star /></el-icon>
            </span>
            <span class="col-watched">
              <el-icon v-if="it.Watched" color="var(--el-color-success)"><Select /></el-icon>
            </span>
          </div>
        </el-scrollbar>
      </div>

      <!-- 时间线视图 -->
      <div v-if="viewMode==='timeline'" class="timeline">
        <el-timeline>
          <el-timeline-item
            v-for="it in list"
            :key="it.Id"
            :timestamp="formatDate(it.ReleaseDate)"
            placement="top"
            :color="it.IsFavorite ? 'var(--el-color-warning)' : 'var(--el-color-primary)'">
            <div class="tl-row">
              <img v-if="it.SmallPicUrl" :src="it.SmallPicUrl" class="mini-cover tl" />
              <div class="tl-meta">
                <div class="tl-title">
                  <span class="vid-cell" style="margin-right:8px">{{ it.Code }}</span>
                  <span class="text-ellipsis">{{ titleOf(it) }}</span>
                </div>
                <div class="tl-sub">{{ it.ActorList.join(', ') }} · {{ it.GenreList.join('/') }}</div>
              </div>
            </div>
          </el-timeline-item>
        </el-timeline>
      </div>
    </div>

    <!-- 空状态 -->
    <EmptyState v-else
      :mode="isSearching ? 'search' : 'empty'"
      :keyword="keyword"
      :classify-key="classifyKey" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { EditPen, VideoCamera, Star, Select, MagicStick, Refresh, PriceTag, Delete } from '@element-plus/icons-vue';
import VideoCard from './VideoCard.vue';
import EmptyState from './EmptyState.vue';
import type { VideoItemDetail, VideoViewMode } from '@/types';
import { VideoUtils } from '@/utils/video.utils';
import { useSelectionStore } from '@/stores/selection.store';
import { useCompressDialog } from '@/composables/use-compress-dialog';

const props = withDefaults(defineProps<{
  list: VideoItemDetail[];
  viewMode?: VideoViewMode;
  isEdit?: boolean;
  blurNude?: boolean;
  cardRadius?: number;
  aspect?: string;
  isSearching?: boolean;
  keyword?: string;
  classifyKey?: string;
}>(), {
  viewMode: 'grid',
  isEdit: false,
  blurNude: false,
  cardRadius: 10,
  aspect: '3 / 4',
  isSearching: false,
  keyword: '',
  classifyKey: '',
});

const emit = defineEmits<{
  select: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }];
  'edit-action': [action: string];
  /** 某条刮削完成并已写库 */
  scraped: [dataId: number];
  /** 未同步条数变化（供工具栏徽标） */
  'unsynced-count': [n: number];
}>();

/* ---------- 多选（全局 SelectionStore，跨页/跨 Tab 保持） ---------- */
const selection = useSelectionStore();
const unsyncedCount = ref(0);

/** 「未同步」判定：标题 / 网页地址 / 图片地址任一为空（与后端 filterUnsyncedDataIds 同口径） */
function isUnsynced(it: VideoItemDetail): boolean {
  const raw: any = it.raw || {};
  const title = String(it.Title || '').trim();
  const webUrl = String(raw.WebUrl ?? '').trim();
  const imageUrls = String(raw.ImageUrls ?? '').trim();
  return !title || !webUrl || !imageUrls;
}

/** 列表/时间线视图的标题：无标题时回退到原文件名（Path 的 basename），与 VideoCard 一致 */
function titleOf(it: VideoItemDetail): string {
  const t = it.Title || it.Title2 || it.Code
  if (t) return t
  const p = (it as any).Path || ''
  if (!p) return '未命名视频'
  const base = p.split(/[\\/]/).pop() || ''
  return base.replace(/\.[^.]+$/, '') || '未命名视频'
}

const unsyncedIds = computed(() => props.list.filter(isUnsynced).map(it => it.Id));

watch(unsyncedIds, ids => {
  unsyncedCount.value = ids.length;
  emit('unsynced-count', ids.length);
}, { immediate: true });

const partChecked = computed(() => {
  const total = props.list.length;
  if (!total) return false;
  const c = props.list.filter(it => selection.isSelected(it.Id)).length;
  return c > 0 && c < total;
});
const allChecked = computed({
  get: () => props.list.length > 0 && props.list.every(it => selection.isSelected(it.Id)),
  set: _v => { /* 通过 checkAll 方法设置 */ },
});
function checkAll(val: boolean): void {
  if (val) selection.selectAll(props.list.map(it => it.Id));
  else selection.deselectAll(props.list.map(it => it.Id));
}
function onSelectAll(): void { selection.selectAll(props.list.map(it => it.Id)); }
function onInvert(): void { selection.invert(props.list.map(it => it.Id)); }
function onSelectUnsynced(): void {
  const ids = unsyncedIds.value;
  if (!ids.length) return;
  selection.selectAll(ids);
}
function onClearSel(): void { selection.deselectAll(props.list.map(it => it.Id)); }

/**
 * 右键「无损压缩」：
 * - 若处于批量选择模式且该片已被勾选 → 压缩所有勾选的影片
 * - 否则只压缩这一部
 */
const { api, hasApi } = useApi();
const compressDlg = useCompressDialog();
function onCtxCompress(v: VideoItemDetail): void {
  const picked = selection.active && selection.isSelected(v.Id)
    ? props.list.filter(it => selection.isSelected(it.Id))
    : [v];
  const list = picked.map(it => ({
    DataID: Number(it.DataID ?? it.Id),
    VID: it.Code || '',
    Title: it.Title || '',
    Path: String((it as any).Path || ''),
    Size: Number((it as any).Size || 0),
  })).filter(x => !!x.Path);
  // Path 为空（未扫描到本地文件）时 dialog.open 会静默丢弃，这里给出明确提示
  if (!list.length) {
    ElMessage.warning('所选影片没有本地文件路径，无法压缩（请先扫描入库或重新关联文件）');
    return;
  }
  if (list.length < picked.length) {
    ElMessage.warning(`已跳过 ${picked.length - list.length} 部没有本地文件路径的影片`);
  }
  compressDlg.open(list);
}

/* ---------- FFmpeg 工具：截图 / GIF / 媒体信息 ---------- */

/** 右键时取「勾选的多部」还是「仅这一部」，与压缩保持一致 */
function targetsOf(v: VideoItemDetail): VideoItemDetail[] {
  return selection.active && selection.isSelected(v.Id)
    ? props.list.filter(it => selection.isSelected(it.Id))
    : [v];
}

/** 过滤掉没有本地路径的，并给出提示（ffmpeg 吃不到文件就没法干活） */
function withPaths(picked: VideoItemDetail[], action: string): VideoItemDetail[] {
  const ok = picked.filter(it => !!(it as any).Path);
  if (!ok.length) {
    ElMessage.warning(`所选影片没有本地文件路径，无法${action}（请先扫描入库或重新关联文件）`);
    return [];
  }
  if (ok.length < picked.length) {
    ElMessage.warning(`已跳过 ${picked.length - ok.length} 部没有本地文件路径的影片`);
  }
  return ok;
}

/** 生成截图：走后台任务（screenshotManager），不阻塞界面 */
async function onCtxFfScreenshot(v: VideoItemDetail): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  const list = withPaths(targetsOf(v), '生成截图');
  if (!list.length) return;
  let okCount = 0;
  for (const it of list) {
    try {
      const r: any = await api.ffmpeg.screenshotTask({
        dataId: Number(it.DataID ?? it.Id),
        videoPath: String((it as any).Path || ''),
      });
      if (r?.ok) okCount++;
      else ElMessage.error(`${it.Code || it.Title || '影片'}：${r?.error || '提交失败'}`);
    } catch (e: any) {
      ElMessage.error(`${it.Code || it.Title || '影片'}：${e?.message || e}`);
    }
  }
  if (okCount) ElMessage.success(`已提交 ${okCount} 个截图任务，可在任务面板查看进度`);
}

/** 生成 GIF 预览：同样走后台任务 */
async function onCtxFfGif(v: VideoItemDetail): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  const list = withPaths(targetsOf(v), '生成 GIF');
  if (!list.length) return;
  let okCount = 0;
  for (const it of list) {
    try {
      const r: any = await api.ffmpeg.gifTask({
        dataId: Number(it.DataID ?? it.Id),
        videoPath: String((it as any).Path || ''),
      });
      if (r?.ok) okCount++;
      else ElMessage.error(`${it.Code || it.Title || '影片'}：${r?.error || '提交失败'}`);
    } catch (e: any) {
      ElMessage.error(`${it.Code || it.Title || '影片'}：${e?.message || e}`);
    }
  }
  if (okCount) ElMessage.success(`已提交 ${okCount} 个 GIF 任务，可在任务面板查看进度`);
}

/** 查看媒体信息：读一次 ffprobe，弹窗展示（单部，多了没意义） */
async function onCtxFfMediaInfo(v: VideoItemDetail): Promise<void> {
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  const p = String((v as any).Path || '');
  if (!p) { ElMessage.warning('没有本地文件路径，无法读取媒体信息'); return; }
  try {
    const r: any = await api.ffmpeg.info(p);
    if (!r?.ok || !r?.data) { ElMessage.error('读取失败：' + (r?.error || '未知错误')); return; }
    const d = r.data;
    const rows: [string, string][] = [
      ['文件', d.fileName || ''],
      ['时长', d.duration ? `${Math.floor(d.duration / 60)} 分 ${Math.round(d.duration % 60)} 秒` : '—'],
      ['分辨率', d.resolution || '—'],
      ['帧率', d.fps ? `${d.fps} fps` : '—'],
      ['视频编码', d.codec || '—'],
      ['音频编码', d.audioCodec || '—'],
      ['封装格式', d.format || '—'],
      ['码率', d.bitrate ? `${Math.round(d.bitrate / 1000)} kbps` : '—'],
      ['体积', d.size ? (d.size / 1024 / 1024).toFixed(1) + ' MB' : '—'],
    ];
    ElMessageBox.alert(
      rows.map(([k, val]) => `<div style="display:flex;gap:12px;line-height:1.9"><span style="width:76px;color:#909399">${k}</span><span>${val}</span></div>`).join(''),
      `媒体信息 · ${v.Code || v.Title || ''}`,
      { dangerouslyUseHTMLString: true, confirmButtonText: '关闭' }
    );
  } catch (e: any) {
    ElMessage.error('读取异常：' + (e?.message || e));
  }
}
function clearSelection(): void { selection.clear(); }

/**
 * 勾选变化
 * - Shift：以锚点为起点的区间多选
 * - 普通：单条取反，并把该位置设为新锚点
 */
function onToggleEdit(id: number, val: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }): void {
  if (mods?.shift && typeof mods.index === 'number') {
    selection.selectRange(props.list.map(it => it.Id), mods.index);
  } else {
    selection.toggle(id, val);
  }
  if (typeof mods?.index === 'number') selection.setAnchor(mods.index);
  emit('toggle-edit', id, val);
}

/* 供父级（MainView 批量操作）读取/控制选中集 */
defineExpose({
  getSelectedIds: () => selection.ids(),
  getUnsyncedIds: () => unsyncedIds.value,
  selectAll: () => onSelectAll(),
  selectUnsynced: () => onSelectUnsynced(),
  clearSelection,
});

function onCardClick(it: VideoItemDetail): void {
  emit('select', it);
}

/* ---------- 列表辅助 ---------- */
function rateRef(it: VideoItemDetail) { return { value: it.Rating || 0 }; }
function formatDate(d?: number | string): string {
  if (!d) return '—';
  const s = String(d);
  if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  const dt = new Date(Number(d));
  if (isNaN(dt.getTime())) return s.slice(0, 10);
  return dt.toISOString().slice(0, 10);
}
</script>

<style scoped>
.video-grid-container {
  width: 100%; height: 100%;
  display: flex; flex-direction: column;
  padding: 10px;
  min-width: 0; min-height: 0;
}
.edit-banner {
  flex-shrink: 0;
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  padding: 8px 14px;
  background: var(--chip-primary-bg);
  border: 1px solid var(--chip-primary-border);
  color: var(--chip-primary-fg);
  border-radius: 8px;
  margin-bottom: 10px;
  font-size: 13px;
  font-weight: 600;
}
.edit-banner .sel-count b { font-size: 15px; margin: 0 2px; }
.edit-banner .banner-spacer { flex: 1 1 auto; min-width: 8px; }

.grid-inner {
  flex: 1; min-height: 0; min-width: 0;
  overflow: auto;
  padding: 4px;
}
.grid-inner.view-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  /* 关键修复：auto 轨道在容器高度不足时会停在 min-content，导致卡片被压缩成"长条"；
     显式用 max-content 让行高按卡片完整内容（封面+信息区）撑开，溢出交给滚动 */
  grid-auto-rows: max-content;
  gap: 14px 10px;
}
.grid-inner.compact {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  grid-auto-rows: max-content;
  gap: 10px 8px;
}

/* 列表视图 */
.list-table {
  height: 100%;
  display: flex; flex-direction: column;
  border: 1px solid var(--divider-color);
  border-radius: 8px;
  background: var(--window-bg);
}
.list-header, .list-row {
  display: grid;
  grid-template-columns: 40px 72px 100px 1fr 1.2fr 130px 110px 50px 50px;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12.5px;
}
.list-header {
  font-weight: 600;
  color: var(--window-sub-fg);
  background: var(--tabbar-bg);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}
.list-body { flex: 1; min-height: 0; }
.list-row {
  border-bottom: 1px solid var(--divider-color);
  cursor: pointer;
  transition: background .12s;
}
.list-row:hover { background: var(--sidebar-hover-bg); }
.list-row.checked { background: var(--el-color-primary-light-8); }
.mini-cover {
  width: 52px; height: 70px; object-fit: cover;
  border-radius: 4px;
}
.mini-cover.tl { width: 80px; height: 110px; }
.vid-cell {
  display: inline-block;
  background: var(--chip-primary-bg);
  color: var(--chip-primary-fg);
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 11px;
}

/* 时间线 */
.timeline { padding: 10px 6px; }
.tl-row {
  display: flex; align-items: flex-start;
  gap: 14px;
}
.tl-meta { flex: 1; min-width: 0; }
.tl-title {
  font-weight: 600;
  color: var(--window-fg);
  display: flex; align-items: center;
  margin-bottom: 4px;
}
.tl-sub {
  font-size: 12px;
  color: var(--window-muted-fg);
}
</style>