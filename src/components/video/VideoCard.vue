<!--
  视频卡片 VideoCard.vue
  布局（垂直 5 项）：
    1. 顶部图片（海报/缩略图/预览图，BigPicUrl → SmallPicUrl → 占位图）
    2. 番号（Code）
    3. 发行日期（ReleaseDate）
    4. 评分（Rating / 星级）
    5. 视频名称（Title / Title2）
  交互：
    - 单击图片区域：emit('open-detail', video) → 父组件打开独立详情 BrowserWindow
    - 单击卡片主体空白：emit('click', video) → 父组件单选
    - 双击卡片主体：emit('open-detail', video)
    - 右上角：收藏（点击气泡 stopPropagation）
    - 中间悬浮：播放按钮（stopPropagation）
-->
<template>
  <div
    class="video-card"
    :class="{
      'is-le': blurNude,
      'is-favorite': !!video.IsFavorite,
      'is-edit': isEdit,
      'checked': _checked,
    }"
    :style="{ '--card-radius': radius + 'px' }"
    @click="onCardBodyClick($event)"
    @dblclick="onCardDblClick"
    @contextmenu.prevent="onCtxMenu($event)">

    <!-- ====== 1. 图片区（顶部） ====== -->
    <div
      class="card-cover-wrap"
      title="单击打开视频详情"
      @click.stop="onCoverClick">
      <img
        v-if="coverUrl"
        :src="coverUrl"
        alt="cover"
        class="card-cover"
        loading="lazy"
        @error="onCoverError" />
      <div v-else class="card-cover placeholder">
        <el-icon :size="56" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
        <div class="ph-hint">{{ video.Code || '无封面' }}</div>
      </div>

      <!-- 收藏角标 -->
      <button
        v-if="!isEdit"
        class="corner-btn fav"
        :title="video.IsFavorite ? '取消收藏' : '收藏'"
        @click.stop="toggleFav">
        <el-icon :size="16"><Star :fill="video.IsFavorite ? 'var(--jvedio-star-color)' : 'none'" /></el-icon>
      </button>

      <!-- 播放按钮（居中悬浮） -->
      <button
        v-if="!isEdit && video.Path"
        class="play-btn"
        title="播放视频"
        @click.stop="playVideo">
        <el-icon :size="24"><VideoPlay /></el-icon>
      </button>

      <!-- 编辑态 勾选框 -->
      <label v-if="isEdit" class="corner-check">
        <el-checkbox v-model="_checked" size="large" @change.stop="onCheckedChange" />
      </label>      <!-- 标签戳：未看/已看/中字/不同步 -->
      <div class="card-stamps">
        <span v-if="video.HideSync" class="stamp nosync">不同步</span>
        <span v-if="video.Watched" class="stamp watched">已看</span>
        <span v-else class="stamp unwatched">未看</span>
        <span v-if="hasSubtitle" class="stamp subtitle">中字</span>
      </div>

      <!-- 星级（浮在图片底部，5分制） -->
      <div class="cover-rate" v-if="(video.Rating ?? 0) > 0">
        <el-rate v-model="rateReadonly" disabled size="small" :max="5" />
      </div>
    </div>

    <!-- ====== 2~5. 信息区（垂直堆叠） ====== -->
    <div class="card-meta">
      <!-- 2. 番号（无番号时用默认占位） -->
      <div class="meta-row meta-code" :title="video.Code || ''">
        <span class="code-chip">{{ video.Code || '未标识' }}</span>
      </div>

      <!-- 3. 发行日期（无时用默认） -->
      <div class="meta-row meta-date">
        <el-icon :size="12" color="var(--window-muted-fg)"><Calendar /></el-icon>
        <span>{{ formatDate(video.ReleaseDate) || '未知日期' }}</span>
      </div>

      <!-- 4. 评分（数值版，无时用默认） -->
      <div class="meta-row meta-rating">
        <el-icon :size="12" color="var(--jvedio-star-color)"><StarFilled /></el-icon>
        <span class="rating-num">{{ formatRating(video.Rating) }}</span>
      </div>

      <!-- 5. 名称（无时回退为番号，再无时用默认） -->
      <div
        class="meta-row meta-title text-ellipsis-line2"
        :title="video.Title || video.Title2 || video.Code || ''">
        {{ video.Title || video.Title2 || video.Code || '未命名视频' }}
      </div>
    </div>

    <!-- 播放进度条（如果有） -->
    <div v-if="video.Progress && video.Progress > 0" class="progress-bar">
      <div class="progress-fill" :style="{ width: Math.min(100, video.Progress) + '%' }" />
    </div>

    <!-- 右键菜单 -->
    <VideoContextMenu
      ref="ctxMenuRef"
      @sync="ctxSync"
      @adv-sync="ctxSync"
      @edit="ctxEdit"
      @add-to-list="ctxAddToList"
      @tag-manage="ctxTagManage"
      @open-location="ctxOpenLocation"
      @open-web="ctxOpenWeb"
      @copy-file="ctxCopyFile"
      @clear-info="ctxClearInfo"
      @delete-info="ctxDeleteInfo"
      @delete-file="ctxDeleteFile"
      @toggle-hide-sync="ctxToggleHideSync"
      @ext-nfo="ctxExtNfo"
      @ext-copy-path="ctxExtCopyPath"
      @ext-open-location="ctxExtOpenLocation"
      :hide-sync="!!video.HideSync" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Star, StarFilled, VideoPlay, VideoCamera, Calendar,
} from '@element-plus/icons-vue';
import type { VideoItemDetail } from '@/types';
import { VideoUtils } from '@/utils/video.utils';
import { useApi } from '@/composables/use-api';
import { useSelectionStore } from '@/stores/selection.store';
import { coverUrl as coverFromJson, parseImageUrls } from '@/utils/image.utils';
import VideoContextMenu from './VideoContextMenu.vue';

const props = withDefaults(defineProps<{
  video: VideoItemDetail;
  blurNude?: boolean;
  radius?: number;
  aspect?: string;
  isEdit?: boolean;
  checked?: boolean;
  /** 在当前列表中的索引（Shift 区间多选用） */
  index?: number;
}>(), {
  blurNude: false,
  radius: 12,
  aspect: '3 / 4',
  isEdit: false,
  checked: false,
});

const emit = defineEmits<{
  click: [v: VideoItemDetail];
  'open-detail': [v: VideoItemDetail];
  play: [v: VideoItemDetail];
  favorite: [vid: number, isFav: boolean];
  'toggle-edit': [id: number, checked: boolean, mods?: { index?: number; shift?: boolean; ctrl?: boolean }];
  /** 刮削完成且已写库，父级可据此刷新列表 */
  scraped: [dataId: number];
}>();

const router = useRouter();
const { api, hasApi } = useApi();
const selection = useSelectionStore();
const ctxMenuRef = ref<InstanceType<typeof VideoContextMenu> | null>(null);

/* ---------- 封面 URL（优先本地落盘路径 → BigPicUrl/SmallPicUrl 兜底） ---------- */
function computeCover(v: any): string | undefined {
  const local = coverFromJson(parseImageUrls(v?.ImageUrls))
  if (local) return local
  return v?.BigPicUrl || v?.SmallPicUrl || undefined
}
const coverUrl = ref<string | undefined>(computeCover(props.video));
watch(
  () => [(props.video as any).ImageUrls, props.video.BigPicUrl, props.video.SmallPicUrl] as const,
  () => { coverUrl.value = computeCover(props.video); },
);
function onCoverError(): void {
  // 大图加载失败就降级小图；再失败留占位
  if (coverUrl.value && props.video.SmallPicUrl && coverUrl.value !== props.video.SmallPicUrl) {
    coverUrl.value = props.video.SmallPicUrl;
  } else {
    coverUrl.value = undefined;
  }
}

/* ---------- 状态 ---------- */
const _checked = ref(props.checked);
watch(() => props.checked, v => _checked.value = v);

const rateReadonly = computed({
  get: () => props.video.Rating ?? 0,
  set: () => { /* 只读 */ },
});
const hasSubtitle = computed(() => VideoUtils.hasCnSubtitle(props.video));

/* ---------- 格式化 ---------- */
function formatDate(d?: number | string): string {
  if (!d) return '';
  const s = String(d);
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const dt = new Date(Number(d));
  if (isNaN(dt.getTime())) return s.slice(0, 10);
  return dt.toISOString().slice(0, 10);
}
function formatRating(r: number | null | undefined): string {
  if (r == null || isNaN(Number(r))) return '0.0';
  const n = Number(r);
  if (n <= 0) return '0.0';
  return n.toFixed(1);
}

/* ---------- 交互 ---------- */
function toggleChecked(mods?: { index?: number; shift?: boolean; ctrl?: boolean }): void {
  _checked.value = !_checked.value;
  emit('toggle-edit', props.video.Id, _checked.value, {
    index: props.index,
    shift: mods?.shift,
    ctrl: mods?.ctrl,
  });
}
function onCardBodyClick(e: MouseEvent): void {
  // 编辑态：点卡片即勾选；按住 Shift 走区间多选
  if (props.isEdit) { toggleChecked({ shift: e.shiftKey }); return; }
  // 非编辑态：Ctrl/Cmd + 单击 = 快捷勾选，不必先进入选择模式
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    selection.toggle(props.video.Id);
    selection.setAnchor(props.index ?? -1);
    return;
  }
  emit('click', props.video);
}
function onCardDblClick(): void {
  if (props.isEdit) return;
  emit('open-detail', props.video);
}
function onCoverClick(e: MouseEvent): void {
  // 编辑态下点击图片 = 勾选/取消，而不是打开详情窗口
  if (props.isEdit) { toggleChecked({ shift: e.shiftKey }); return; }
  // Ctrl/Cmd + 单击图片同样只勾选
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    selection.toggle(props.video.Id);
    selection.setAnchor(props.index ?? -1);
    return;
  }
  // 单击图片 = 打开独立详情窗口（按最新需求："单击图片进入视频详情窗口，独立窗口"）
  emit('open-detail', props.video);
}
function toggleFav(): void {
  props.video.IsFavorite = !props.video.IsFavorite;
  emit('favorite', props.video.Id, props.video.IsFavorite);
}
function playVideo(): void { emit('play', props.video); }
function onCtxMenu(e: MouseEvent): void {
  e.preventDefault();
  e.stopPropagation();
  ctxMenuRef.value?.open(e.clientX, e.clientY);
}
function onCheckedChange(e: any): void {
  emit('toggle-edit', props.video.Id, _checked.value, {
    index: props.index,
    shift: !!e?.shiftKey,
  });
}

/* ---------- 右键菜单操作 ---------- */
/** 番号（VID/Code），用于刮削识别 */
const dataIdStr = computed(() => String(props.video.VID || props.video.Code || '').trim());
/** 数据库主键 DataID，所有写库/打开类 IPC 都必须用这个，不能用 VID */
const dataId = computed(() => Number(props.video.Id ?? props.video.DataID ?? 0));
export type WebType = 'bus' | 'db' | 'library' | 'fc2'

/**
 * 右键「同步信息」：走完整刮削链路（抓取 → 入库 → 下载海报/缩略图/演员头像）
 * 【修复】此前只调 crawler.fetch（仅抓取、不入库、不下载图片），
 *        同步成功也只弹个 toast，数据库和界面都不会有任何变化。
 */
async function ctxSync(opts?: { downloadPreview?: boolean; force?: boolean }): Promise<void> {
  const vid = dataIdStr.value;
  const myDataId = dataId.value;
  const t0 = Date.now();
  if (!vid) { ElMessage.warning('该视频没有可用的番号/VID，无法同步'); return; }
  if (!(hasApi && api?.scrape?.start)) {
    ElMessage.info('当前环境不支持刮削（缺少 scrape IPC）');
    return;
  }

  const loadingMsg = ElMessage({
    type: 'info',
    message: `正在同步 ${vid} …（含入库与下载图片，详细日志见主进程终端 / 日志文件）`,
    duration: 0,   // 由 finally 手动关闭，避免任务长跑时提示提前消失
  });

  // 监听本次任务的进度/完成事件（按 dataId 过滤）
  let settled = false;
  const offProgress = api.scrape?.onProgress?.((s: any) => {
    if (Number(s?.dataId) !== myDataId) return;
    // ElMessage 的 MessageHandler 不支持就地改文案，进度只写控制台（可展开查看各阶段）
    console.log(`[Sync] ${vid} ${s?.progress ?? 0}% ${s?.message || ''}`);
  });
  const offDone = api.scrape?.onDone?.((s: any) => {
    if (Number(s?.dataId) !== myDataId) return;
    settled = true;
    cleanup();
    loadingMsg.close();
    const dur = Date.now() - t0;
    if (s?.success) {
      ElMessage.success(`同步完成（${(dur / 1000).toFixed(1)}s）`);
      emit('scraped', myDataId);
    } else {
      ElMessage.error(`同步失败：${s?.message || '未知错误'}`);
    }
  });
  function cleanup(): void {
    try { offProgress?.() } catch {}
    try { offDone?.() } catch {}
  }

  try {
    const r = await api.scrape.start({
      dataId: myDataId || undefined,
      vid,
      dbId: undefined,
      downloadPreview: opts?.downloadPreview ?? false,
      force: opts?.force ?? false,
    });
    if (!r?.ok) {
      settled = true;
      cleanup();
      loadingMsg.close();
      ElMessage.error('同步启动失败：' + (r?.error || '未知错误'));
      return;
    }
    // 兜底：60s 后无论是否收到 done 事件都收掉提示，防止事件丢失时卡住
    setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      loadingMsg.close();
      ElMessage.warning(`同步 ${vid} 仍在进行中，请在任务面板查看进度`);
    }, 60000);
  } catch (e: any) {
    settled = true;
    cleanup();
    loadingMsg.close();
    ElMessage.error('同步异常：' + (e?.message || e));
  }
}
function ctxEdit(): void { emit('open-detail', props.video); }
/** 加入清单：弹出输入框 → 持久化到 custom_list（video:addToList） */
async function ctxAddToList(): Promise<void> {
  try {
    const { value } = await ElMessageBox.prompt('输入清单名称（如：想看、已下载）', '加入清单', {
      confirmButtonText: '加入', cancelButtonText: '取消',
      inputPattern: /\S+/, inputErrorMessage: '名称不能为空',
    });
    const name = (value || '').trim();
    if (!name) return;
    if (hasApi && api?.video?.addToList) {
      const r: any = await api.video.addToList(String(dataId.value), name);
      if (r?.ok) { ElMessage.success(`已加入清单「${name}」`); return; }
      ElMessage.error('加入清单失败：' + (r?.error || '未知错误'));
      return;
    }
    ElMessage.info(`加入清单「${name}」（演示）`);
  } catch { /* 取消 */ }
}
/** 标签管理：逗号分隔 → 全量覆盖 metadata_to_label（video:setLabels） */
async function ctxTagManage(): Promise<void> {
  const current = (props.video.LabelList || []).join('，');
  try {
    const { value } = await ElMessageBox.prompt('输入标签，多个用逗号 / 、分隔', '标签管理', {
      confirmButtonText: '保存', cancelButtonText: '取消', inputValue: current,
    });
    const tags = (value || '')
      .split(/[，,、]/).map(s => s.trim()).filter(Boolean);
    if (hasApi && api?.video?.setLabels) {
      const r: any = await api.video.setLabels(String(dataId.value), tags);
      if (r?.ok) { ElMessage.success('标签已更新'); emit('scraped', dataId.value); return; }
      ElMessage.error('标签保存失败：' + (r?.error || '未知错误'));
      return;
    }
    ElMessage.info(`标签：${tags.join('，') || '（清空）'}（演示）`);
  } catch { /* 取消 */ }
}
async function ctxOpenLocation(type: string): Promise<void> {
  // 注意：openPath 按 DataID 回查路径，必须传 dataId（不能用 VID）
  if (!hasApi || !api?.videoOps) {
    ElMessage.info(`打开${type === 'image' ? '图片' : '视频'}所在位置（演示）`);
    return;
  }
  try {
    let ok = false;
    if (type === 'image') {
      // 图片：解析真实大图文件后打开其所在文件夹
      ok = await api.videoOps.openImageFolder(String(dataId.value));
    } else {
      ok = await api.videoOps.openPath(0, String(dataId.value));
    }
    if (ok) {
      ElMessage.success(type === 'image' ? '已打开图片所在文件夹' : '已在资源管理器中定位视频');
    } else {
      ElMessage.warning('未找到对应文件，可能尚未下载图片或视频已被移动');
    }
  } catch {
    ElMessage.error('打开位置失败');
  }
}
function ctxOpenWeb(): void {
  const url = props.video.raw?.WebUrl || '';
  if (!url) { ElMessage.warning('没有可用的网页地址'); return; }
  if (hasApi && api?.videoOps?.openWeb) { api.videoOps.openWeb(url); return; }
  ElMessage.info(`打开网址：${url}`);
}
/** 复制文件：把文件本身放进剪贴板（可粘贴进资源管理器），同时写入路径文本 */
async function ctxCopyFile(): Promise<void> {
  if (!props.video.Path) { ElMessage.warning('没有文件路径'); return; }
  if (hasApi && api?.videoOps?.copyFile) {
    const ok = await api.videoOps.copyFile(props.video.Path);
    if (ok) { ElMessage.success('已复制文件到剪贴板'); return; }
    ElMessage.error('复制失败');
    return;
  }
  // 非 Electron 环境兜底：复制路径文本
  try { await navigator.clipboard.writeText(props.video.Path); ElMessage.success('已复制路径'); }
  catch { ElMessage.info(`复制文件：${props.video.Path}`); }
}
/** 标记为/取消「不需要同步」：扫描新增会跳过 HideSync=1 的影片 */
function ctxToggleHideSync(): void {
  const myDataId = dataId.value
  const target = props.video.HideSync ? 0 : 1
  if (hasApi && api?.video?.setHideSync) {
    api.video.setHideSync(String(myDataId), !!target)
      .then((r: any) => {
        if (r?.ok) {
          props.video.HideSync = target
          ElMessage.success(target ? '已标记为不需要同步（扫描新增将跳过）' : '已取消「不需要同步」标记')
          // 触发列表刷新，让卡片立即反映最新状态
          emit('scraped', myDataId)
        } else {
          ElMessage.error('标记失败：' + (r?.error || '未知错误'))
        }
      })
      .catch((e: any) => ElMessage.error('标记异常：' + (e?.message || e)))
  } else {
    ElMessage.info(target ? '已标记为不需要同步（演示）' : '已取消标记（演示）')
    props.video.HideSync = target
    emit('scraped', myDataId)
  }
}
function ctxClearInfo(): void {
  ElMessageBox.confirm('确认清空该视频的所有信息？', '清空信息', { type: 'warning' })
    .then(() => {
      if (hasApi && api?.video?.update) {
        api.video.update(String(dataId.value), { Title: '', VID: '', Director: '', Series: '', Studio: '', Publisher: '', Plot: '' });
        ElMessage.success('已清空信息');
      } else {
        ElMessage.info('清空信息（演示）');
      }
      // 【修复】清空后默认刷新视频列表，让卡片立即反映最新状态
      emit('scraped', dataId.value);
    })
    .catch(() => {});
}
async function ctxDeleteInfo(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认删除该视频信息？（仅从库中移除，不删除源文件）', '删除信息', { type: 'warning' });
  } catch { return; }
  if (hasApi && api?.videoOps?.deleteInfo) {
    const ok = await api.videoOps.deleteInfo(String(dataId.value));
    if (ok) {
      ElMessage.success('已删除信息');
      // 【修复】删除后默认刷新视频列表，移除已删条目
      emit('scraped', dataId.value);
      return;
    }
    ElMessage.error('删除失败');
    return;
  }
  ElMessage.info('删除信息（演示）');
  emit('scraped', dataId.value);
}
/** 扩展功能：生成 NFO */
async function ctxExtNfo(): Promise<void> {
  if (hasApi && api?.nfo?.exportByDataId) {
    const r: any = await api.nfo.exportByDataId(String(dataId.value));
    if (r?.ok) { ElMessage.success('NFO 已生成'); return; }
    ElMessage.error('生成 NFO 失败：' + (r?.error || '未知错误'));
    return;
  }
  ElMessage.info('生成 NFO（演示）');
}
/** 扩展功能：复制路径到剪贴板 */
async function ctxExtCopyPath(): Promise<void> {
  const p = props.video.Path || '';
  if (!p) { ElMessage.warning('没有文件路径'); return; }
  if (hasApi && api?.videoOps?.copyPath) {
    const ok = await api.videoOps.copyPath(p);
    if (ok) { ElMessage.success('已复制路径到剪贴板'); return; }
    ElMessage.error('复制失败');
    return;
  }
  try { await navigator.clipboard.writeText(p); ElMessage.success('已复制路径'); }
  catch { ElMessage.info(`路径：${p}`); }
}
/** 扩展功能：在资源管理器打开所在位置 */
async function ctxExtOpenLocation(): Promise<void> {
  if (hasApi && api?.videoOps?.openPath) {
    const ok = await api.videoOps.openPath(0, String(dataId.value));
    if (ok) return;
    ElMessage.error('打开所在位置失败');
    return;
  }
  ElMessage.info('在资源管理器打开（演示）');
}
async function ctxDeleteFile(): Promise<void> {
  if (!props.video.Path) { ElMessage.warning('没有文件路径'); return; }
  try {
    await ElMessageBox.confirm(
      `确认删除文件？\n${props.video.Path}\n此操作不可恢复！`,
      '删除文件',
      { type: 'error', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    );
  } catch { return; }
  if (hasApi && api?.videoOps?.deleteFile) {
    const ok = await api.videoOps.deleteFile(props.video.Path);
    if (ok) { ElMessage.success('文件已删除'); return; }
    ElMessage.error('删除文件失败');
    return;
  }
  ElMessage.info('删除文件（演示）');
}
</script>

<style scoped>
.video-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  background: var(--card-bg, #ffffff);
  border: 1px solid var(--divider-color, #eaecef);
  border-radius: var(--card-radius, 12px);
  overflow: hidden;
  cursor: pointer;
  position: relative;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
}
.video-card:hover {
  transform: translateY(-3px);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.10);
  border-color: var(--el-color-primary-light-5, #a0cfff);
  z-index: 2;
}
.video-card.is-favorite {
  border-color: var(--el-color-warning-light-5, #f5dab1);
}
.video-card.checked {
  border-color: var(--el-color-primary, #409eff);
  box-shadow: 0 0 0 2px var(--el-color-primary-light-6, #79bbff) inset;
}

/* ========== 1. 封面区 ========== */
.card-cover-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 3 / 4;
  background: linear-gradient(135deg, var(--el-color-info-light-9, #f4f4f5), var(--el-color-primary-light-9, #ecf5ff));
  overflow: hidden;
  cursor: zoom-in;
  flex-shrink: 0;
}
.card-cover {
  width: 100%;
  height: 100%;
  object-fit: contain; /* 【修复】完整展示海报，不再被 cover 裁切 */
  object-position: center;
  display: block;
  background: var(--el-color-info-light-9, #f4f4f5); /* contain 留白区底色，避免突兀 */
  transition: transform .3s ease;
}
.video-card:hover .card-cover {
  transform: scale(1.04);
}
.card-cover.placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.ph-hint {
  font-size: 12px;
  color: var(--window-muted-fg, #909399);
  font-weight: 600;
  letter-spacing: 0.5px;
}
.video-card.is-le .card-cover {
  filter: blur(30px) brightness(0.9);
  transform: scale(1.12);
}

/* 角标按钮（收藏/编辑勾选） */
.corner-btn {
  position: absolute;
  width: 32px;
  height: 32px;
  border: none;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: #ffffff;
  border-radius: 999px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all .15s ease;
}
.corner-btn.fav { top: 10px; right: 10px; color: var(--jvedio-star-color, #e6a23c); }
.corner-btn:hover { background: rgba(15, 23, 42, 0.62); transform: scale(1.1); }
.video-card.is-favorite .corner-btn.fav {
  background: rgba(230, 162, 60, 0.92);
  color: #fff;
}

.play-btn {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%) scale(0.9);
  opacity: 0;
  width: 58px;
  height: 58px;
  border: none;
  background: linear-gradient(135deg, #ff8a3d, #ef6c00);
  color: #fff;
  border-radius: 999px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 8px 22px rgba(239, 108, 0, 0.38);
  transition: all .2s ease;
}
.video-card:hover .play-btn { opacity: 1; transform: translate(-50%, -50%) scale(1); }
.play-btn:hover { filter: brightness(1.08); }

.corner-check {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 30px;
  height: 30px;
  background: rgba(255, 255, 255, 0.92);
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.card-stamps {
  position: absolute;
  left: 10px;
  top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.stamp {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  font-weight: 700;
  color: #fff;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  letter-spacing: 0.3px;
}
.stamp.unwatched { background: rgba(64, 158, 255, 0.9); }
.stamp.watched   { background: rgba(103, 194, 58, 0.9); }
.stamp.subtitle  { background: rgba(245, 108, 108, 0.9); }
.stamp.nosync    { background: rgba(144, 147, 153, 0.92); }

.cover-rate {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 8px;
  display: flex;
  justify-content: flex-end;
  padding: 2px 6px;
  background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.55) 100%);
  pointer-events: none;
}

/* ========== 2~5. 信息区（5 项垂直的其中 4 项） ========== */
.card-meta {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.meta-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--window-fg, #303133);
  line-height: 1.4;
  min-width: 0;
}
.meta-code { font-size: 12px; }
.code-chip {
  display: inline-block;
  padding: 2px 10px;
  border-radius: 999px;
  background: var(--el-color-primary-light-8, #d9ecff);
  color: var(--el-color-primary, #409eff);
  font-weight: 700;
  letter-spacing: 0.5px;
}
.meta-date {
  color: var(--window-muted-fg, #909399);
  font-size: 12px;
}
.meta-rating {
  color: var(--jvedio-star-color, #e6a23c);
  font-size: 12px;
  font-weight: 600;
}
.rating-num { letter-spacing: 0.3px; }
.meta-title {
  font-weight: 600;
  color: var(--window-fg, #1f2937);
  margin-top: 2px;
  height: 2.8em; /* 2 行高度 */
}
.text-ellipsis-line2 {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

/* ========== 播放进度条 ========== */
.progress-bar {
  height: 3px;
  background: var(--divider-color, #ebeef5);
  flex-shrink: 0;
}
.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--el-color-primary, #409eff), var(--el-color-success, #67c23a));
  transition: width .3s ease;
}
</style>
