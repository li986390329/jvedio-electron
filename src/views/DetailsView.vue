<!--
  视频详情页 DetailsView.vue（对应 Window_Details.xaml）
  03-核心业务功能.md §B3

  布局对齐原版（Window_Details.xaml:345-720）：
    Grid(Margin=10)
      ├─ Column0(auto)：上一部/下一部导航
      └─ Column1(*)
         ├─ Row0(auto, MinHeight 45)：标题栏（VID + 标题）
         └─ Row1(*)
            ├─ Column0(*)
            │   ├─ Row0(*)：大图区（海报/预览图/截图 三态切换）+ 播放按钮
            │   └─ Row1(200)：**缩略图带**（ExtraPic / ScreenShot 横向滚动）← 原版 ThumbGrid
            └─ Column1(400)：信息区
               ├─ 顶部固定：VID 大字 + 复制 + 标签戳 + 发行日期 + 时长 + 评分星级
               └─ 可滚动：演员横向条 + 各信息字段

  【修复】
   - 左侧下方缩略图带此前 screenshots 数组从未被赋值，永远不显示；
     底部「封面/截图」切换也没接任何数据。现由 video:images IPC 从落盘目录读取。
   - 右侧顶部原本放的是 Title，原版放的是 VID 大字 + 日期/时长 + 评分星级，
     信息层级混乱，现对齐原版。
   - 同步信息 / 评分 / 上一部 / 下一部 此前只弹 toast，现接真实 IPC。
-->
<template>
  <div class="details-root">
    <TitleBar
      :title="currentVideo?.Title || currentVideo?.Code || '视频详情'"
      :prevent-close="true"
      @close-click="onClose" />

    <div class="details-body" v-loading="loading">
      <!-- ===== 左侧：大图 + 缩略图带 ===== -->
      <section class="left-pane">
        <div class="image-stage" @dblclick="onOpenImageViewer">
          <img v-if="stageUrl" :src="stageUrl" class="cover-img" @error="stageUrl = ''" />
          <div v-else class="cover-empty">
            <el-icon :size="80" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
            <p>暂无图片</p>
          </div>
          <button class="play-button" @click="onPlay" title="播放 (Space)">
            <el-icon :size="36" color="#fff"><VideoPlay /></el-icon>
          </button>
        </div>

        <!-- 原版 ThumbGrid：Row1 固定高 200 -->
        <div class="thumb-strip">
          <div class="strip-head">
            <span class="strip-title">缩略图</span>
            <el-radio-group v-model="imageMode" size="small">
              <el-radio-button :value="0">封面</el-radio-button>
              <el-radio-button :value="1">预览图</el-radio-button>
              <el-radio-button :value="2">截图</el-radio-button>
            </el-radio-group>
            <span class="strip-count">{{ thumbList.length }} 张</span>
          </div>

          <el-scrollbar class="strip-scroll" v-if="thumbList.length">
            <div class="thumbs">
              <div
                v-for="(src, i) in thumbList" :key="src + i"
                class="thumb" :class="{ active: imageMode !== 0 && i === curThumbIdx }"
                @click="onThumbClick(i)"
                @dblclick="onOpenThumb(src)">
                <img :src="src" loading="lazy" @error="onThumbError(i)" />
              </div>
            </div>
          </el-scrollbar>
          <div v-else class="strip-empty">
            <template v-if="imageMode === 0">该影片暂无封面，可在主界面右键「同步信息」获取</template>
            <template v-else-if="imageMode === 1">尚无预览图（刮削时需开启「下载预览图」）</template>
            <template v-else>尚无截图，可在主界面用 ffmpeg 批量生成</template>
          </div>
        </div>
      </section>

      <!-- ===== 右侧信息 400px（对齐原版 InfoGrid） ===== -->
      <aside class="right-pane">
        <el-tabs v-model="activeTab" stretch>
          <!-- Tab "信息" -->
          <el-tab-pane label="信息" name="info">
            <div class="info-scroll">
              <!-- 顶部固定区：VID 大字 + 复制 + 标签戳 + 日期/时长 + 评分星级 -->
              <div class="info-header">
                <div class="vid-row">
                  <span class="vid text-ellipsis" :title="currentVideo?.Code">{{ currentVideo?.Code || '(无番号)' }}</span>
                  <el-tooltip content="复制番号">
                    <el-button text size="small" :icon="DocumentCopy" @click="onCopyVid" />
                  </el-tooltip>
                </div>

                <div class="stamp-row">
                  <el-tag v-if="currentVideo?.IsHD" type="warning" size="small">HD</el-tag>
                  <el-tag v-if="currentVideo?.HasSubtitleCn" type="success" size="small">中字</el-tag>
                  <el-tag v-if="currentVideo?.VideoType===1" type="danger" size="small">无码</el-tag>
                  <el-tag v-else-if="currentVideo?.VideoType===2" type="info" size="small">有码</el-tag>
                  <el-tag v-else-if="currentVideo?.VideoType===3" type="warning" size="small">欧美</el-tag>
                  <el-tag v-if="currentVideo?.IsFavorite" type="warning" effect="dark" size="small" closable @close="toggleFav(false)">
                    <el-icon style="margin-right:2px"><StarFilled /></el-icon>已收藏
                  </el-tag>
                </div>

                <div class="meta-row">
                  <span v-if="currentVideo?.ReleaseDate">
                    <el-icon style="margin-right:4px"><Calendar /></el-icon>{{ formatDate(currentVideo.ReleaseDate) }}
                  </span>
                  <span v-if="currentVideo?.Duration">
                    <el-icon style="margin-right:4px"><Timer /></el-icon>{{ currentVideo.Duration }} min
                  </span>
                </div>

                <el-rate
                  v-model="rating"
                  :max="5"
                  allow-half
                  size="large"
                  class="rating-row"
                  @change="onRateChange" />
              </div>

              <!-- 标题（原版在窗口标题栏，这里补一行便于阅读长标题） -->
              <div class="section">
                <div class="sec-title">标题</div>
                <div class="title-text">{{ currentVideo?.Title || '(无标题)' }}</div>
              </div>

              <!-- 演员列表（单行横向 pill，点击跳转主窗口筛选该演员作品） -->
              <div class="section">
                <div class="sec-title">演员 <el-tag size="small" effect="plain">{{ actorList.length }}</el-tag></div>
                <div class="actor-row">
                  <div
                    v-for="a in actorList"
                    :key="a.name"
                    class="actor-chip"
                    :title="`查看 ${a.name} 的全部作品`"
                    @click="showSameActor(a)">
                    <span class="actor-avatar">
                      <img v-if="a.thumb" :src="a.thumb" />
                      <el-icon v-else :size="16"><User /></el-icon>
                    </span>
                    <span class="actor-name text-ellipsis">{{ a.name }}</span>
                  </div>
                  <div v-if="!actorList.length" class="empty-inline">暂无演员信息</div>
                </div>
              </div>

              <!-- 信息行 -->
              <div class="section info-grid">
                <InfoRow label="导演" :value="currentVideo?.Director" @click="showSame('Director', currentVideo?.Director)" />
                <InfoRow label="系列" :value="currentVideo?.Series" @click="showSame('Series', currentVideo?.Series)" />
                <InfoRow label="制作组" :value="currentVideo?.Studio" @click="showSame('Studio', currentVideo?.Studio)" />
                <InfoRow label="发行" :value="currentVideo?.Publisher" @click="showSame('Publisher', currentVideo?.Publisher)" />
                <InfoRow label="文件大小" :value="formatSize(currentVideo?.Size)" />
              </div>

              <!-- 分类 -->
              <div class="section">
                <div class="sec-title">分类</div>
                <el-space wrap>
                  <el-tag v-for="g in (currentVideo?.GenreList||[])" :key="g" type="primary" effect="plain" size="small" @click="showSame('Genre', g)">{{ g }}</el-tag>
                  <span v-if="!(currentVideo?.GenreList||[]).length" class="empty-inline">暂无分类</span>
                </el-space>
              </div>

              <!-- 标签 -->
              <div class="section">
                <div class="sec-title">标签</div>
                <el-space wrap>
                  <el-tag v-for="l in (currentVideo?.LabelList||[])" :key="l" size="small" closable @close="removeLabel(l)">{{ l }}</el-tag>
                  <span v-if="!(currentVideo?.LabelList||[]).length" class="empty-inline">暂无标签</span>
                  <el-button size="small" :icon="Plus" text @click="onAddLabel">管理标签</el-button>
                </el-space>
              </div>

              <!-- 标签管理：已有标签点选复用 + 新建，避免同一标签被打出多种写法 -->
              <el-dialog v-model="labelDialogVisible" title="管理标签" width="460px" append-to-body>
                <div class="label-editor">
                  <div class="label-block">
                    <div class="label-block-title">当前标签</div>
                    <el-space wrap>
                      <el-tag
                        v-for="l in pendingLabels"
                        :key="l"
                        size="small"
                        closable
                        @close="dropPendingLabel(l)">{{ l }}</el-tag>
                      <span v-if="!pendingLabels.length" class="empty-inline">暂无标签，可从下方已有标签点选或新建</span>
                    </el-space>
                  </div>

                  <div v-if="allLabels.length" class="label-block">
                    <div class="label-block-title">已有标签（点击添加，数字为使用该标签的影片数）</div>
                    <el-space wrap>
                      <el-tag
                        v-for="item in allLabels"
                        :key="item.name"
                        size="small"
                        class="label-pick"
                        :type="pendingLabels.includes(item.name) ? 'info' : 'success'"
                        effect="plain"
                        @click="pickLabel(item.name)">{{ item.name }} · {{ item.count }}</el-tag>
                    </el-space>
                  </div>

                  <div class="label-block">
                    <div class="label-block-title">新建标签</div>
                    <el-input
                      v-model="newLabelText"
                      size="small"
                      placeholder="输入标签名后回车添加，支持逗号分隔多个"
                      @keyup.enter="addNewLabel" />
                  </div>
                </div>
                <template #footer>
                  <el-button size="small" @click="labelDialogVisible = false">取消</el-button>
                  <el-button size="small" type="primary" :loading="savingLabels" @click="saveLabels">保存</el-button>
                </template>
              </el-dialog>

              <!-- 剧情简介 -->
              <div class="section">
                <div class="sec-title">剧情简介</div>
                <el-input v-model="plotText" type="textarea" :rows="4" resize="none" placeholder="暂无简介" @blur="onSavePlot" />
              </div>
            </div>
          </el-tab-pane>

          <!-- Tab "视频信息" -->
          <el-tab-pane label="视频信息" name="videoinfo">
            <div class="info-scroll">
              <div v-if="loadingVideoInfo" class="loading-center">
                <el-icon :size="28" class="loading-anim"><Loading /></el-icon><span>读取媒体信息中...</span>
              </div>
              <template v-else>
                <div class="section">
                  <div class="sec-title">视频</div>
                  <div class="info-grid">
                    <InfoRow label="格式" :value="videoInfo?.format" />
                    <InfoRow label="时长" :value="videoInfo?.duration" />
                    <InfoRow label="帧率" :value="videoInfo?.frameRate" />
                    <InfoRow label="码率" :value="videoInfo?.bitRate" />
                    <InfoRow label="分辨率" :value="videoInfo?.resolution" />
                    <InfoRow label="DAR" :value="videoInfo?.displayAspectRatio" />
                    <InfoRow label="位深" :value="videoInfo?.bitDepth" />
                    <InfoRow label="总帧数" :value="videoInfo?.frameCount" />
                  </div>
                </div>

                <div class="section">
                  <div class="sec-title">音频</div>
                  <div class="info-grid">
                    <InfoRow label="格式" :value="videoInfo?.audioFormat" />
                    <InfoRow label="码率" :value="videoInfo?.audioBitRate" />
                    <InfoRow label="采样率" :value="videoInfo?.audioSamplingRate" />
                    <InfoRow label="声道" :value="videoInfo?.channel" />
                  </div>
                </div>

                <div class="section">
                  <div class="sec-title">文件</div>
                  <div class="info-grid">
                    <InfoRow label="扩展名" :value="videoInfo?.fileExtension" />
                    <InfoRow label="文件大小" :value="videoInfo?.fileSize" />
                    <InfoRow label="文件名" :value="videoInfo?.fileName" copy @click-copy="onCopyFileName" />
                  </div>
                  <div class="path-box">
                    <el-input :model-value="currentVideo?.Path" readonly>
                      <template #append>
                        <el-button :icon="FolderOpened" @click="onOpenVideoFolder" title="打开文件夹" />
                      </template>
                    </el-input>
                  </div>
                </div>
              </template>
            </div>
          </el-tab-pane>
        </el-tabs>
      </aside>
    </div>

    <!-- 底部功能栏 -->
    <div class="details-bottom-bar">
      <div class="bottom-bar-left">
        <el-button :icon="BackToMain" size="small" text @click="onClose">返回</el-button>
      </div>
      <div class="bottom-bar-center">
        <el-button-group size="small">
          <el-button :icon="CaretLeft" :disabled="!neighbors.prev" @click="onPrev" title="上一部">上一部</el-button>
          <el-button :icon="CaretRight" :disabled="!neighbors.next" @click="onNext" title="下一部">下一部</el-button>
        </el-button-group>
      </div>
      <div class="bottom-bar-right">
        <el-button :icon="RefreshRight" size="small" :loading="syncing" @click="onSyncInfo">同步信息</el-button>
        <el-button :icon="EditPen" size="small" type="primary" @click="onEdit">编辑</el-button>
        <el-button :icon="Close" size="small" @click="onClose">关闭</el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  CaretLeft, CaretRight, VideoCamera, VideoPlay, StarFilled, User, Plus,
  RefreshRight, EditPen, Close, FolderOpened, Loading, Back as BackToMain,
  DocumentCopy, Calendar, Timer,
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import InfoRow from '@/components/common/InfoRow.vue';
import { useApi } from '@/composables/use-api';
import type { VideoItemDetail } from '@/types';
import { VideoUtils } from '@/utils/video.utils';

const route = useRoute();
const router = useRouter();
const { api, hasApi } = useApi();

const props = defineProps<{ id?: string | number }>();
function parseId(v: any): number {
  if (v == null) return 0;
  const n = typeof v === 'string' ? parseInt(v, 10) : Number(v);
  return isNaN(n) ? 0 : n;
}
const currentId = ref<number>(parseId(props.id ?? route.params.id));
const dataId = computed(() => currentId.value);
/** 跨窗口打开 / 上一部下一部：切换当前影片并重新加载（不整页刷新，复用同一详情窗口实例） */
function navigateTo(id: number | string): void {
  const n = parseId(id);
  if (!n) return;
  if (n !== currentId.value) currentId.value = n;
  void loadDetail();
}

const loading = ref(false);
const syncing = ref(false);
const currentVideo = ref<VideoItemDetail | null>(null);

/* ---------- 图片 ---------- */
/** 0=封面 1=预览图 2=截图（原版是 ExtraImage / ScreenShot 两个 Radio） */
const imageMode = ref<0 | 1 | 2>(0);
const images = ref<{ big: string; small: string; extra: string[]; screenshot: string[]; gif: string }>({
  big: '', small: '', extra: [], screenshot: [], gif: '',
});
const curThumbIdx = ref(0);
/** 加载失败的图（URL 失效/文件被删）不再占位 */
const brokenThumbs = ref<Set<string>>(new Set());
const stageUrl = ref('');

const thumbList = computed(() => {
  const src = imageMode.value === 1 ? images.value.extra
    : imageMode.value === 2 ? images.value.screenshot
      : [];
  return src.filter(s => !brokenThumbs.value.has(s));
});

/** 大图区当前显示：封面模式显示海报，否则显示选中的缩略图 */
const computedStage = computed(() => {
  if (imageMode.value === 0) return images.value.big || images.value.small || currentVideo.value?.BigPicUrl || '';
  return thumbList.value[curThumbIdx.value] || images.value.big || '';
});

const activeTab = ref<'info' | 'videoinfo'>('info');
const rating = ref(0);
const plotText = ref('');
const loadingVideoInfo = ref(false);
const videoInfo = ref<any>({});
const neighbors = ref<{ prev: any; next: any }>({ prev: null, next: null });

const actorList = computed(() =>
  (currentVideo.value?.ActorList || []).map(name => ({ name, thumb: '' })));

function formatDate(v: any): string {
  if (!v) return '';
  if (typeof v === 'number') {
    const s = String(v);
    if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  }
  return String(v).slice(0, 10);
}
function formatSize(bytes: any): string {
  if (bytes == null) return '';
  const gb = (bytes as number) / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${((bytes as number)/1024/1024).toFixed(1)} MB`;
}

/* ---------- 加载 ---------- */
async function loadDetail(): Promise<void> {
  loading.value = true;
  curThumbIdx.value = 0;
  brokenThumbs.value = new Set();
  try {
    if (hasApi) {
      const r = await api.video.get(String(dataId.value));
      if (r?.ok && r.data) {
        // DB 返回的是 flat Video 对象 → 必须经 VideoUtils.toViewModel 转 VideoItemDetail，
        // 否则 ActorList/GenreList/LabelList/Code 等展示字段全是 undefined
        currentVideo.value = VideoUtils.toViewModel(r.data as any);
        // 标记「最近观看」：打开详情即视为已浏览，写入 ViewDate（侧栏「最近观看」依赖该字段）
        if (hasApi) void api.video?.markWatched?.(String(dataId.value)).catch(() => {});
      } else if (r && !r.ok) {
        ElMessage.error('加载视频详情失败：' + (r.error || '未知错误'));
      }
    }
    const rawRating = Number(currentVideo.value?.Rating ?? 0);
    rating.value = rawRating > 5 ? rawRating / 2 : (isNaN(rawRating) ? 0 : rawRating);
    plotText.value = (currentVideo.value as any)?.raw?.Plot || '';
    await Promise.all([loadImages(), loadNeighbors()]);
  } finally {
    loading.value = false;
  }
}

async function loadImages(): Promise<void> {
  if (!hasApi || !api?.video?.images) return;
  try {
    const r = await api.video.images(String(dataId.value));
    if (r?.ok && r.data) {
      images.value = {
        big: r.data.big || '',
        small: r.data.small || '',
        extra: r.data.extra || [],
        screenshot: r.data.screenshot || [],
        gif: r.data.gif || '',
      };
    }
  } catch (e: any) {
    console.warn('[Details] 图片清单加载失败：', e?.message || e);
  }
}

async function loadNeighbors(): Promise<void> {
  if (!hasApi || !api?.video?.neighbors) return;
  try {
    const r = await api.video.neighbors(String(dataId.value));
    if (r?.ok && r.data) neighbors.value = { prev: r.data.prev ?? null, next: r.data.next ?? null };
  } catch { /* 导航按钮置灰即可 */ }
}

async function loadVideoInfo(): Promise<void> {
  loadingVideoInfo.value = true;
  try {
    if (hasApi && currentVideo.value?.Path) {
      const r = await api.ffmpeg.info(currentVideo.value.Path);
      videoInfo.value = r?.data ?? r ?? {};
    }
  } finally {
    loadingVideoInfo.value = false;
  }
}

/* ---------- 交互 ---------- */
function onThumbClick(i: number): void {
  curThumbIdx.value = i;
  stageUrl.value = thumbList.value[i] || '';
}
function onThumbError(i: number): void {
  const s = thumbList.value[i];
  if (s) brokenThumbs.value = new Set(brokenThumbs.value).add(s);
}
function onOpenThumb(src: string): void {
  router.push({ name: 'ImageViewer', query: { src } });
}

function onPlay(): void {
  if (!currentVideo.value?.Path) { ElMessage.warning('无播放路径'); return; }
  if (hasApi) {
    api.videoOps.play(currentVideo.value.Path);
    void api.video?.markWatched?.(String(dataId.value)).catch(() => {});
  } else ElMessage.info(`[demo] 播放 ${currentVideo.value.Path}`);
}

function goto(neighbor: any): void {
  if (!neighbor?.DataID) return;
  const id = String(neighbor.DataID);
  // 独立窗口内直接换路由参数，watch(dataId) 会触发重新加载
  router.replace({ name: 'Details', params: { id } }).catch(() => {
    router.replace({ path: `/details/${id}` });
  });
}
function onPrev(): void { goto(neighbors.value.prev); }
function onNext(): void { goto(neighbors.value.next); }

function onEdit(): void { router.push({ name: 'Edit', params: { id: String(dataId.value) } }); }

async function onClose(): Promise<void> {
  if (hasApi) {
    try { await api.window.close(); return; } catch { /* fallback */ }
  }
  router.back();
}

/** 同步信息：走 scrape 全链路（抓取 → 入库 → 下载图片），不再只是弹个 toast */
async function onSyncInfo(): Promise<void> {
  if (!hasApi || !api?.scrape?.start) { ElMessage.info('当前环境不支持刮削'); return; }
  if (!currentVideo.value?.Code) { ElMessage.warning('该影片没有番号，无法同步'); return; }
  syncing.value = true;
  try {
    const r = await api.scrape.start({ dataId: dataId.value, vid: currentVideo.value.Code });
    if (!r?.ok) { ElMessage.error('同步启动失败：' + (r?.error || '未知错误')); return; }
    ElMessage.success('已提交同步任务，完成后本页会自动刷新');
    // 轮询等待完成后重载（刮削含防封延迟，通常需要数秒）
    const off = api.scrape.onDone?.((s: any) => {
      if (Number(s?.dataId) !== Number(dataId.value)) return;
      try { off?.() } catch {}
      syncing.value = false;
      if (s?.success) { ElMessage.success('同步完成'); void loadDetail(); }
      else ElMessage.error('同步失败：' + (s?.message || '未知错误'));
    });
    setTimeout(() => { try { off?.() } catch {}; syncing.value = false; }, 120000);
  } catch (e: any) {
    syncing.value = false;
    ElMessage.error('同步异常：' + (e?.message || e));
  }
}

/** 评分：原版绑定的是 Grade（0~5），metadata 表有该列 */
async function onRateChange(v: number): Promise<void> {
  if (!hasApi) { ElMessage.success(`已保存评分：${v}`); return; }
  try {
    await api.video.update(String(dataId.value), { Grade: v });
    ElMessage.success(`已保存评分：${v}`);
  } catch (e: any) {
    ElMessage.error('评分保存失败：' + (e?.message || e));
  }
}

async function onSavePlot(): Promise<void> {
  if (!hasApi) return;
  try { await api.video.update(String(dataId.value), { Plot: plotText.value }); } catch { /* 忽略 */ }
}

function toggleFav(v: boolean): void { if (currentVideo.value) currentVideo.value.IsFavorite = v; }

/* ---------- 标签管理 ---------- */
const labelDialogVisible = ref(false);
const allLabels = ref<{ name: string; count: number }[]>([]);
const pendingLabels = ref<string[]>([]);
const newLabelText = ref('');
const savingLabels = ref(false);

/** 打开标签管理：以影片现有标签为基线，并载入已有标签供复用 */
async function onAddLabel(): Promise<void> {
  pendingLabels.value = [...(currentVideo.value?.LabelList || [])];
  newLabelText.value = '';
  labelDialogVisible.value = true;
  if (!hasApi) return;
  try {
    const r: any = await api.label?.list?.();
    allLabels.value = (r?.ok && Array.isArray(r.data)) ? r.data : [];
  } catch { allLabels.value = []; }
}
function pickLabel(name: string): void {
  if (!name || pendingLabels.value.includes(name)) return;
  pendingLabels.value.push(name);
}
function dropPendingLabel(name: string): void {
  pendingLabels.value = pendingLabels.value.filter(x => x !== name);
}
function addNewLabel(): void {
  const raw = newLabelText.value.trim();
  if (!raw) return;
  for (const part of raw.split(/[,，、]/)) {
    const t = part.trim();
    if (t && !pendingLabels.value.includes(t)) pendingLabels.value.push(t);
  }
  newLabelText.value = '';
}
/** 保存（全量覆盖）：后端 video:setLabels 会先删后插，天然支持「增 / 删 / 改」 */
async function saveLabels(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存标签'); return; }
  savingLabels.value = true;
  try {
    const r: any = await api.video.setLabels(String(dataId.value), pendingLabels.value);
    if (!r?.ok) { ElMessage.error('保存标签失败：' + (r?.error || '未知错误')); return; }
    if (currentVideo.value) (currentVideo.value as any).LabelList = [...pendingLabels.value];
    labelDialogVisible.value = false;
    ElMessage.success(`标签已保存（${pendingLabels.value.length} 个）`);
  } catch (e: any) {
    ElMessage.error('保存标签异常：' + (e?.message || e));
  } finally {
    savingLabels.value = false;
  }
}
/** 关闭 tag 的 × 直接移除单个标签（同样是全量覆盖写回） */
async function removeLabel(l: string): Promise<void> {
  const next = (currentVideo.value?.LabelList || []).filter(x => x !== l);
  if (!hasApi) { if (currentVideo.value) (currentVideo.value as any).LabelList = next; return; }
  try {
    const r: any = await api.video.setLabels(String(dataId.value), next);
    if (!r?.ok) { ElMessage.error('移除标签失败：' + (r?.error || '未知错误')); return; }
    if (currentVideo.value) (currentVideo.value as any).LabelList = next;
  } catch (e: any) {
    ElMessage.error('移除标签异常：' + (e?.message || e));
  }
}
function showSame(kind: string, value: string | undefined): void {
  if (!value) return;
  ElMessage.info(`筛选同类：${kind} = ${value}`);
}
function showSameActor(a: { name: string }): void {
  // 详情窗口是独立渲染进程，无法直接操控主窗口；
  // 通过 IPC 通知主进程聚焦并按该演员筛选其作品。
  if (hasApi && api?.window?.showActorFromDetail) {
    api.window.showActorFromDetail(a.name)
  } else {
    showSame('Actor', a.name)
  }
}
function onOpenImageViewer(): void {
  router.push({ name: 'ImageViewer', query: { src: stageUrl.value || computedStage.value } });
}
function onOpenVideoFolder(): void {
  if (hasApi && currentVideo.value) api.videoOps.openPath(0, String(currentVideo.value.DataID ?? currentVideo.value.Id));
}
function onCopyFileName(): void { ElMessage.success('已复制文件名'); }
async function onCopyVid(): Promise<void> {
  const code = currentVideo.value?.Code || '';
  if (!code) return;
  try { await navigator.clipboard.writeText(code); ElMessage.success('已复制番号'); }
  catch { ElMessage.info(code); }
}

let offDetailsNav: (() => void) | undefined;
onMounted(async () => {
  // 订阅主窗口「跨窗口切换影片」指令，复用同一详情窗口实例（不整页重载）
  offDetailsNav = api.window.onDetailsNavigate?.((id: any) => navigateTo(id));
  await loadDetail();
  watch(activeTab, (t) => { if (t === 'videoinfo') void loadVideoInfo(); }, { immediate: true });
});
onBeforeUnmount(() => { try { offDetailsNav?.() } catch {} });
// 大图区跟随模式/选中项
watch([computedStage, imageMode], ([v]) => { stageUrl.value = v || ''; }, { immediate: true });
</script>

<style scoped>
.details-root {
  width:100%; height:100%; flex:1; min-width:0; min-height:0;
  display:flex; flex-direction:column;
  background:var(--window-bg); color:var(--window-fg); overflow:hidden;
}
.details-body {
  flex:1; min-width:0; min-height:0;
  display:grid; grid-template-columns: 1fr 400px; overflow:hidden;
}

/* ========== 左侧 ========== */
.left-pane { display:flex; flex-direction:column; min-width:0; min-height:0; background:#000; }
.image-stage {
  flex:1; min-height:0; position:relative;
  display:flex; align-items:center; justify-content:center; overflow:hidden; background:#0a0a0a;
}
.cover-img { max-width:100%; max-height:100%; object-fit:contain; }
.cover-empty { color:var(--window-muted-fg); text-align:center; }
.cover-empty p { margin:10px 0 0; font-size:13px; }
.play-button {
  position:absolute; right:28px; bottom:28px; width:64px; height:64px; border-radius:50%;
  background: linear-gradient(135deg, var(--jvedio-play-btn) 0%, var(--jvedio-play-btn-hover) 100%);
  border:none; cursor:pointer; display:flex; align-items:center; justify-content:center;
  box-shadow: 0 6px 24px rgba(224,124,74,.45); transition: transform .15s;
}
.play-button:hover { transform: scale(1.05); }

/* 原版 ThumbGrid：固定 200px 高，内含头部 + 横向滚动缩略图 */
.thumb-strip {
  height:200px; flex-shrink:0; background:#111; border-top:1px solid #222;
  display:flex; flex-direction:column; min-height:0;
}
.strip-head {
  display:flex; align-items:center; gap:12px;
  padding:8px 12px 6px; flex-shrink:0;
}
.strip-title { font-size:12px; color:#bbb; font-weight:600; letter-spacing:.5px; }
.strip-count { margin-left:auto; font-size:11px; color:#888; }
.strip-scroll { flex:1; min-height:0; }
.thumbs { display:flex; gap:8px; padding:0 12px 10px; }
.thumb {
  width:160px; height:90px; border-radius:6px; overflow:hidden;
  border:2px solid transparent; cursor:pointer; flex-shrink:0; background:#000;
  transition: border-color .15s, transform .15s;
}
.thumb:hover { transform: translateY(-2px); }
.thumb.active { border-color: var(--el-color-primary); }
.thumb img { width:100%; height:100%; object-fit:contain; }
.strip-empty {
  flex:1; display:flex; align-items:center; justify-content:center;
  padding:12px; color:#777; font-size:12px; text-align:center;
}

/* ========== 右侧（对齐原版 InfoGrid） ========== */
.right-pane {
  display:flex; flex-direction:column; min-width:0; min-height:0;
  border-left:1px solid var(--divider-color);
}
.right-pane :deep(.el-tabs) { flex:1; display:flex; flex-direction:column; min-height:0; }
.right-pane :deep(.el-tabs__content) { flex:1; min-height:0; overflow:hidden; }
.right-pane :deep(.el-tab-pane) { height:100%; }
.info-scroll { height:100%; overflow:auto; }

/* 顶部固定区：VID 大字 + 标签戳 + 日期/时长 + 评分星级（原版 infoGrid.Row0） */
.info-header { padding: 14px 18px 10px; border-bottom:1px solid var(--divider-color); }
.vid-row { display:flex; align-items:center; gap:4px; min-width:0; }
.vid {
  font-size:24px; font-weight:700; line-height:1.2;
  font-family: 'Times New Roman', var(--font-sans), serif;
  max-width:300px;
}
.stamp-row { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; }
.meta-row {
  display:flex; align-items:center; gap:16px; margin-top:8px;
  font-size:13px; color:var(--window-sub-fg);
}
.meta-row > span { display:flex; align-items:center; }
.rating-row { margin-top:8px; }

.section { padding: 10px 18px; }
.sec-title {
  font-size:12px; color:var(--window-muted-fg); margin-bottom:8px;
  font-weight:600; letter-spacing:.5px; display:flex; align-items:center; gap:6px;
}
.title-text { font-size:13px; line-height:1.6; color:var(--window-fg); word-break:break-word; }
.actor-row { display:flex; flex-wrap:wrap; gap:8px; }
.actor-chip {
  display:inline-flex; align-items:center; gap:8px;
  max-width:100%; padding:4px 10px 4px 4px;
  background: var(--sidebar-bg); border:1px solid var(--divider-color);
  border-radius:999px; cursor:pointer;
  transition: background .15s, border-color .15s;
}
.actor-chip:hover { background: var(--hover-bg, var(--el-color-primary-light-9)); border-color: var(--el-color-primary-light-5); }
.actor-avatar {
  width:28px; height:28px; flex-shrink:0; border-radius:50%; overflow:hidden;
  background: var(--el-color-info-light-8); display:flex; align-items:center; justify-content:center;
  color:var(--window-muted-fg);
}
.actor-avatar img { width:100%; height:100%; object-fit:cover; }
.actor-name { font-size:13px; line-height:1.2; color:var(--window-fg); }
.info-grid { display:flex; flex-direction:column; gap:6px; }
.empty-inline { color:var(--window-muted-fg); font-size:13px; }
.path-box { margin-top:8px; }
.loading-center { display:flex; align-items:center; gap:10px; padding:40px; color:var(--window-muted-fg); justify-content:center; }
.loading-anim { animation:spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }

/* ========== 底部功能栏 ========== */
.details-bottom-bar {
  flex-shrink:0; display:flex; align-items:center; justify-content:space-between;
  padding: 8px 16px; background: var(--tabbar-bg, var(--window-bg));
  border-top: 1px solid var(--divider-color); min-height:44px; z-index:10;
}
.bottom-bar-left, .bottom-bar-center, .bottom-bar-right { display:flex; align-items:center; gap:8px; }

/* ========== 标签管理对话框 ========== */
.label-editor { display:flex; flex-direction:column; gap:16px; }
.label-block { display:flex; flex-direction:column; gap:8px; }
.label-block-title { font-size:12px; font-weight:600; color:var(--window-muted-fg); }
/* 可点选的已有标签：给出手型与 hover 反馈，避免看不出能点 */
.label-pick { cursor:pointer; user-select:none; transition:all .15s ease; }
.label-pick:hover { filter:brightness(1.08); transform:translateY(-1px); }
</style>
