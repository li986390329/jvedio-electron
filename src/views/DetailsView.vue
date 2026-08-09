<!--
  视频详情页 DetailsView.vue（对应 Window_Details.xaml）
  03-核心业务功能.md §B3
  窗口规格：1230×720
  结构：顶部分（切换栏 30×60 上一部 + 2 Radio ExtraImage/ScreenShot）+ 标题栏(MinHeight45 拖拽+同步/编辑/关闭)
       + Row1 内容：左 *（图片区 + 播放钮 + 缩略图带 200）+ 右 400（Tab "信息" / "视频信息"）
--><template>
  <div class="details-root">
    <TitleBar
      :title="currentVideo?.Title || currentVideo?.Code || '视频详情'"
      :prevent-close="true"
      @close-click="onClose" />

    <div class="details-body" v-loading="loading">
      <!-- 左侧图片区域 -->
      <section class="left-pane">
        <div class="image-stage" @dblclick="onOpenImageViewer">
          <img v-if="coverUrl" :src="coverUrl" class="cover-img" @error="coverUrl = ''" />
          <div v-else class="cover-empty">
            <el-icon :size="80" color="var(--window-muted-fg)"><VideoCamera /></el-icon>
          </div>
          <button class="play-button" @click="onPlay" title="播放 (Space)">
            <el-icon :size="36" color="#fff"><VideoPlay /></el-icon>
          </button>
        </div>
        <el-scrollbar class="thumb-strip" v-if="screenshots.length">
          <div class="thumbs">
            <div v-for="(src, i) in screenshots" :key="i" class="thumb" :class="{ active: i === curShotIdx }" @click="curShotIdx = i">
              <img :src="src" />
            </div>
          </div>
        </el-scrollbar>
      </section>

      <!-- 右侧信息 400px -->
      <aside class="right-pane">
        <el-tabs v-model="activeTab" stretch>
          <!-- Tab "信息" -->
          <el-tab-pane label="信息" name="info">
            <div class="info-header">
              <h2 class="title text-ellipsis" :title="currentVideo?.Title">{{ currentVideo?.Title || '(无标题)' }}</h2>
              <div class="stamp-row">
                <el-tag v-if="currentVideo?.IsHD" type="warning">HD</el-tag>
                <el-tag v-if="currentVideo?.HasSubtitleCn" type="success">中字</el-tag>
                <el-tag v-if="currentVideo?.VideoType===1" type="danger">无码</el-tag>
                <el-tag v-if="currentVideo?.VideoType===2" type="info">有码</el-tag>
                <el-tag v-else-if="currentVideo?.VideoType===3" type="warning">欧美</el-tag>
                <el-chip v-if="currentVideo?.IsFavorite" type="warning" effect="dark" closable @close="toggleFav(false)">
                  <el-icon style="margin-right:4px"><StarFilled /></el-icon>已收藏
                </el-chip>
              </div>
            </div>

            <!-- 演员列表 -->
            <div class="section">
              <div class="sec-title">演员 <el-tag size="small" effect="plain">{{ actorList.length }}</el-tag></div>
              <div class="actor-row">
                <div v-for="a in actorList" :key="a.name" class="actor-chip" @click="showSameActor(a)">
                  <div class="actor-avatar">
                    <img v-if="a.thumb" :src="a.thumb" />
                    <el-icon v-else :size="22"><User /></el-icon>
                  </div>
                  <div class="actor-name">{{ a.name }}</div>
                </div>
                <div v-if="!actorList.length" class="empty-inline">暂无演员信息</div>
              </div>
            </div>

            <!-- 信息行：导演/系列/厂商/类别 -->
            <div class="section info-grid">
              <InfoRow label="番号" :value="currentVideo?.Code" copy />
              <InfoRow label="导演" :value="currentVideo?.Director" @click="showSame('Director', currentVideo?.Director)" />
              <InfoRow label="系列" :value="currentVideo?.Series" @click="showSame('Series', currentVideo?.Series)" />
              <InfoRow label="制作组" :value="currentVideo?.Studio" @click="showSame('Studio', currentVideo?.Studio)" />
              <InfoRow label="发行" :value="currentVideo?.Publisher" @click="showSame('Publisher', currentVideo?.Publisher)" />
              <InfoRow label="发行日期" :value="formatDate(currentVideo?.ReleaseDate)" />
              <InfoRow label="时长" :value="formatDuration(currentVideo?.Duration)" />
              <InfoRow label="文件大小" :value="formatSize(currentVideo?.Size)" />
              <InfoRow label="评分" v-slot="{ value }">
                <el-rate v-model="rating" :max="5" allow-half size="large" @change="onRateChange" />
              </InfoRow>
              <InfoRow label="标签戳" v-slot>
                <el-space wrap>
                  <el-tag v-for="l in (currentVideo?.LabelList||[])" :key="l" size="small" style="margin-bottom:4px" closable @close="removeLabel(l)">{{ l }}</el-tag>
                  <el-button size="small" :icon="Plus" text @click="onAddLabel">添加标签</el-button>
                </el-space>
              </InfoRow>
              <InfoRow label="分类" v-slot>
                <el-space wrap>
                  <el-tag v-for="g in (currentVideo?.GenreList||[])" :key="g" type="primary" effect="plain" size="small" style="margin-bottom:4px" @click="showSame('Genre', g)">{{ g }}</el-tag>
                  <el-button size="small" :icon="Plus" text>添加</el-button>
                </el-space>
              </InfoRow>
            </div>

            <!-- 剧情简介 -->
            <div class="section">
              <div class="sec-title">剧情简介</div>
              <el-input v-model="plotText" type="textarea" :rows="4" resize="none" placeholder="暂无简介" />
            </div>
          </el-tab-pane>

          <!-- Tab "视频信息" -->
          <el-tab-pane label="视频信息" name="videoinfo">
            <div v-if="loadingVideoInfo" class="loading-center">
              <el-icon :size="28" class="loading-anim"><Loading /></el-icon><span>读取媒体信息中...</span>
            </div>
            <template v-else>
              <div class="sec-title">视频</div>
              <InfoRow label="格式" :value="videoInfo?.format" />
              <InfoRow label="时长" :value="videoInfo?.duration" />
              <InfoRow label="帧率" :value="videoInfo?.frameRate" />
              <InfoRow label="码率" :value="videoInfo?.bitRate" />
              <InfoRow label="分辨率" :value="videoInfo?.resolution" />
              <InfoRow label="DAR" :value="videoInfo?.displayAspectRatio" />
              <InfoRow label="位深" :value="videoInfo?.bitDepth" />
              <InfoRow label="总帧数" :value="videoInfo?.frameCount" />

              <div class="sec-title" style="margin-top:16px">音频</div>
              <InfoRow label="格式" :value="videoInfo?.audioFormat" />
              <InfoRow label="码率" :value="videoInfo?.audioBitRate" />
              <InfoRow label="采样率" :value="videoInfo?.audioSamplingRate" />
              <InfoRow label="声道" :value="videoInfo?.channel" />

              <div class="sec-title" style="margin-top:16px">文件</div>
              <InfoRow label="扩展名" :value="videoInfo?.fileExtension" />
              <InfoRow label="文件大小" :value="videoInfo?.fileSize" />
              <InfoRow label="文件名" :value="videoInfo?.fileName" copy @click-copy="onCopyFileName" />
              <InfoRow label="路径" v-slot>
                <el-input :model-value="currentVideo?.Path" readonly>
                  <template #append>
                    <el-button :icon="FolderOpened" @click="onOpenVideoFolder" title="打开文件夹" />
                  </template>
                </el-input>
              </InfoRow>
            </template>
          </el-tab-pane>
        </el-tabs>
      </aside>
    </div>

    <!-- 底部功能栏（从顶部移下来，确保可点击） -->
    <div class="details-bottom-bar">
      <div class="bottom-bar-left">
        <el-button :icon="BackToMain" size="small" text @click="onClose" style="color:var(--window-fg)">
          返回
        </el-button>
      </div>
      <div class="bottom-bar-center">
        <el-button-group size="small">
          <el-button :icon="CaretLeft" @click="onPrev" title="上一部">上一部</el-button>
          <el-button :icon="CaretRight" @click="onNext" title="下一部">下一部</el-button>
        </el-button-group>
        <el-radio-group v-model="imageMode" size="small" style="margin-left:12px;">
          <el-radio-button :value="0">封面</el-radio-button>
          <el-radio-button :value="1">截图</el-radio-button>
        </el-radio-group>
      </div>
      <div class="bottom-bar-right">
        <el-button :icon="RefreshRight" size="small" @click="onSyncInfo">同步信息</el-button>
        <el-button :icon="EditPen" size="small" type="primary" @click="onEdit">编辑</el-button>
        <el-button :icon="Close" size="small" @click="onClose">关闭</el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  CaretLeft, CaretRight, VideoCamera, VideoPlay, StarFilled, User, Plus,
  RefreshRight, EditPen, Close, FolderOpened, Loading, Back as BackToMain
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
const dataId = computed(() => {
  const v = props.id ?? route.params.id;
  return typeof v === 'string' ? parseInt(v, 10) : (v as number);
});

const loading = ref(false);
const currentVideo = ref<VideoItemDetail | null>(null);
const coverUrl = ref('');
const screenshots = ref<string[]>([]);
const curShotIdx = ref(0);
const imageMode = ref<0 | 1>(0);
const activeTab = ref<'info' | 'videoinfo'>('info');
const rating = ref(0);
const plotText = ref('');
const loadingVideoInfo = ref(false);
const videoInfo = ref<any>({});

const actorList = computed(() =>
  (currentVideo.value?.ActorList || []).map(name => ({ name, thumb: '' })));

function formatDate(v: any) {
  if (!v) return '';
  if (typeof v === 'number') {
    const s = String(v);
    if (s.length === 8) return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;
  }
  return String(v).slice(0, 10);
}
function formatDuration(min: any) { return min != null ? `${min} 分钟` : ''; }
function formatSize(bytes: any) {
  if (bytes == null) return '';
  const gb = (bytes as number) / 1024 / 1024 / 1024;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${((bytes as number)/1024/1024).toFixed(1)} MB`;
}

async function loadDetail() {
  loading.value = true;
  try {
    if (hasApi) {
      const r = await api.video.get(String(dataId.value));
      if (r?.ok && r.data) {
        // 【问题 D】DB 返回的是 flat Video 对象 → 必须通过 VideoUtils.toViewModel 转成 VideoItemDetail
        //  否则 ActorList/GenreList/LabelList/Code(VID) 等展示字段都是 undefined，就成了「详情页无内容」
        currentVideo.value = VideoUtils.toViewModel(r.data as any);
      } else if (r && !r.ok) {
        ElMessage.error('加载视频详情失败：' + (r.error || '未知错误'));
      }
    } else {
      currentVideo.value = {
        Id: dataId.value, DataID: dataId.value, Code: `SSNI-${dataId.value}`, Title: '示例影片标题（未接入数据）',
        ActorList: ['Actor A', 'Actor B'], GenreList: ['剧情'], Rating: 4, Grade: 4, Duration: 120,
        ReleaseDate: 20240101, Path: '', BigPicUrl: '', Studio: 'S1 NO.1 STYLE',
        Director: '某某导演', Series: '系列名', IsFavorite: true, Watched: false,
      } as any;
    }
    coverUrl.value = currentVideo.value?.BigPicUrl || '';
    // 评分兼容：若返回的是 10 分制数据（>5），自动转为 5 分制
    const rawRating = Number(currentVideo.value?.Rating ?? 0);
    rating.value = rawRating > 5 ? rawRating / 2 : (isNaN(rawRating) ? 0 : rawRating);
    plotText.value = (currentVideo.value as any)?.Plot || '';
  } finally { loading.value = false; }
}

async function loadVideoInfo() {
  loadingVideoInfo.value = true;
  try {
    if (hasApi && currentVideo.value?.Path) {
      const r = await api.ffmpeg.info(currentVideo.value.Path);
      videoInfo.value = r || {};
    }
  } finally { loadingVideoInfo.value = false; }
}

function onPlay() {
  if (!currentVideo.value?.Path) { ElMessage.warning('无播放路径'); return; }
  if (hasApi) api.videoOps.play(currentVideo.value.Path);
  else ElMessage.info(`[demo] 播放 ${currentVideo.value.Path}`);
}
function onPrev() { ElMessage.info('上一部'); }
function onNext() { ElMessage.info('下一部'); }
function onEdit() { router.push({ name: 'Edit', params: { id: String(dataId.value) } }); }
async function onClose() {
  // 独立详情窗口：关闭当前 BrowserWindow；纯浏览器 Fallback：router.back()
  if (hasApi) {
    try { await api.window.close(); return; } catch (_) { /* 忽略，fallback 路由返回 */ }
  }
  router.back();
}
function onSyncInfo() { ElMessage.success('已启动同步信息任务（演示）'); }
function onRateChange(v: number) { ElMessage.success(`已保存评分：${v}`); }
function toggleFav(v: boolean) { if (currentVideo.value) currentVideo.value.IsFavorite = v; }
function removeLabel(l: string) { ElMessage.info(`移除标签 ${l}`); }
function onAddLabel() { ElMessage.info('添加标签：开发中'); }
function showSame(kind: string, value: string | undefined) {
  if (!value) return;
  ElMessage.info(`筛选同类：${kind} = ${value}`);
}
function showSameActor(a: { name: string }) { showSame('Actor', a.name); }
function onOpenImageViewer() { router.push({ name: 'ImageViewer', query: { src: coverUrl.value } }); }
function onOpenVideoFolder() { if (hasApi && currentVideo.value) api.videoOps.openPath(0, String(currentVideo.value.DataID ?? currentVideo.value.Id)); }
function onCopyFileName() { ElMessage.success('已复制文件名'); }

onMounted(async () => {
  await loadDetail();
  // 独立详情窗口：主进程 createWindow/openDetails 时已经设置好窗口尺寸（1000x720 + 居中）
  // 不要再调用 resizeMain（会强行改成 main 界面 1200x670），保留独立窗口原生尺寸
  watch(activeTab, (t) => { if (t === 'videoinfo') void loadVideoInfo(); }, { immediate: true });
});
watch(dataId, () => void loadDetail());
</script>

<style scoped>
.details-root { width:100%; height:100%; flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; background:var(--window-bg); color:var(--window-fg); overflow:hidden; }
.details-body { flex:1; min-width:0; min-height:0; display:grid; grid-template-columns: 1fr 400px; overflow:hidden; }
.left-pane { display:flex; flex-direction:column; min-width:0; min-height:0; background:#000; }
.image-stage { flex:1; min-height:0; position:relative; display:flex; align-items:center; justify-content:center; overflow:hidden; background:#0a0a0a; }
.cover-img { max-width:100%; max-height:100%; object-fit:contain; }
.cover-empty { color:var(--window-muted-fg); }
.play-button {
  position:absolute; right:28px; bottom:28px; width:64px; height:64px; border-radius:50%;
  background: linear-gradient(135deg, var(--jvedio-play-btn) 0%, var(--jvedio-play-btn-hover) 100%);
  border:none; cursor:pointer; display:flex; align-items:center; justify-content:center;
  box-shadow: 0 6px 24px rgba(224,124,74,.45); transition: transform .15s;
}
.play-button:hover { transform: scale(1.05); }
.thumb-strip { height:120px; background:#111; border-top:1px solid #222; flex-shrink:0; }
.thumbs { display:flex; gap:6px; padding:8px; }
.thumb { width:160px; height:90px; border-radius:6px; overflow:hidden; border:2px solid transparent; cursor:pointer; flex-shrink:0; background:#000; }
.thumb.active { border-color: var(--el-color-primary); }
.thumb img { width:100%; height:100%; object-fit:cover; }

.right-pane { display:flex; flex-direction:column; min-width:0; min-height:0; border-left:1px solid var(--divider-color); }
.right-pane :deep(.el-tabs) { flex:1; display:flex; flex-direction:column; min-height:0; }
.right-pane :deep(.el-tabs__content) { flex:1; min-height:0; overflow:auto; }
.info-header { padding: 16px 18px 8px; border-bottom:1px solid var(--divider-color); margin-bottom:10px; }
.info-header .title { font-size:18px; margin:0 0 8px; font-weight:700; }
.stamp-row { display:flex; gap:6px; flex-wrap:wrap; }
.section { padding: 8px 18px; }
.sec-title { font-size:12px; color:var(--window-muted-fg); margin-bottom:8px; font-weight:600; letter-spacing:.5px; display:flex; align-items:center; gap:6px; }
.actor-row { display:flex; flex-wrap:wrap; gap:10px; }
.actor-chip { width:80px; text-align:center; cursor:pointer; }
.actor-avatar {
  width:60px; height:60px; border-radius:50%; margin:0 auto; overflow:hidden;
  background: var(--sidebar-bg); display:flex; align-items:center; justify-content:center;
  color:var(--window-muted-fg); border:2px solid var(--divider-color);
}
.actor-avatar img { width:100%; height:100%; object-fit:cover; }
.actor-name { font-size:12px; margin-top:6px; color:var(--window-sub-fg); }
.info-grid { display:flex; flex-direction:column; gap:6px; }
.empty-inline { color:var(--window-muted-fg); font-size:13px; }
.action-row { display:flex; gap:10px; justify-content:flex-end; border-top:1px solid var(--divider-color); padding-top:14px; margin-top:6px; }
.loading-center { display:flex; align-items:center; gap:10px; padding:40px; color:var(--window-muted-fg); justify-content:center; }
.loading-anim { animation:spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

/* ========== 底部功能栏 ========== */
.details-bottom-bar {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  background: var(--tabbar-bg, var(--window-bg));
  border-top: 1px solid var(--divider-color);
  min-height: 44px;
  z-index: 10;
}
.bottom-bar-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bottom-bar-center {
  display: flex;
  align-items: center;
  gap: 8px;
}
.bottom-bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
