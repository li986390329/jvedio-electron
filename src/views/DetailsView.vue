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
  - 【FFmpeg 集成】详情页自带「媒体工具」：生成截图 / 生成 GIF / 视频压缩 / 截断片头 / 读取媒体信息。
    没有截图时直接在缩略图带里给出「生成截图」按钮（后台任务 + 就地轮询进度 + 完成后自动切换展示），
    不再需要回到主界面右键批量生成。
-->
<template>
  <div class="details-root">
    <TitleBar
      :title="currentVideo?.Title || currentVideo?.Code || '视频详情'"
      :prevent-close="true"
      @close-click="onClose" />

    <!-- ===== 顶部功能栏（原底部栏上移）：返回 / 翻页 / 操作 =====
         翻页：按钮点击、← → 方向键、中间序号框直接跳转 -->
    <div class="details-top-bar">
      <div class="tb-side tb-left">
        <el-button :icon="BackToMain" size="small" text @click="onClose" title="返回 (Esc)">返回</el-button>
      </div>

      <div class="tb-pager">
        <div class="pager-group">
          <button
            class="pager-btn" :class="{ 'is-disabled': !neighbors.prev }"
            :disabled="!neighbors.prev" :title="prevTip" @click="onPrev">
            <el-icon :size="16"><ArrowLeftBold /></el-icon>
            <span class="pager-text">
              <span class="pager-main">上一部</span>
              <span class="pager-sub">{{ prevCode || '已是第一部' }}</span>
            </span>
          </button>

          <div class="pager-divider" />

          <div class="pager-pos" :title="navTotal ? `共 ${navTotal} 部，可在输入框内直接输入序号回车跳转` : ''">
            <span class="pager-label">第</span>
            <el-input
              v-model="jumpText" class="pager-jump" size="small" :disabled="!navTotal"
              @keyup.enter="onJump" @blur="syncJumpText" />
            <span class="pager-total">/ {{ navTotal || '—' }} 部</span>
          </div>

          <div class="pager-divider" />

          <button
            class="pager-btn pager-btn-next" :class="{ 'is-disabled': !neighbors.next }"
            :disabled="!neighbors.next" :title="nextTip" @click="onNext">
            <span class="pager-text">
              <span class="pager-main">下一部</span>
              <span class="pager-sub">{{ nextCode || '已是最后一部' }}</span>
            </span>
            <el-icon :size="16"><ArrowRightBold /></el-icon>
          </button>
        </div>
      </div>

      <div class="tb-side tb-right">
        <el-button :icon="RefreshRight" size="small" :loading="syncing" @click="onSyncInfo">同步信息</el-button>
        <el-button :icon="EditPen" size="small" type="primary" @click="onEdit">编辑</el-button>
        <el-button :icon="Close" size="small" @click="onClose" title="关闭 (Esc)">关闭</el-button>
      </div>
    </div>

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
              <el-radio-button :value="3">动图</el-radio-button>
            </el-radio-group>
            <span class="strip-count">{{ thumbList.length }} 张</span>
            <!-- 已有截图/动图时给一个「重新生成」，不必回主界面（空状态里另有「生成」按钮） -->
            <el-button
              v-if="(imageMode === 2 || imageMode === 3) && thumbList.length > 0"
              class="strip-regen"
              size="small" text :icon="RefreshRight"
              :loading="ffBusy !== ''"
              @click="imageMode === 2 ? onGenerateScreenshots() : onGenerateGif()">
              重新生成
            </el-button>
          </div>

          <el-scrollbar ref="stripRef" class="strip-scroll" v-if="thumbList.length">
            <!-- 预览图是横向排列：滚轮默认只会纵向滚动，这里把滚轮（含触控板）转成横向滚动 -->
            <div class="thumbs" @wheel="onStripWheel">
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
            <!-- 无截图时直接就地生成，不再需要回主界面用 ffmpeg 批量生成 -->
            <template v-else-if="imageMode === 2">
              <div class="strip-gen">
                <div class="gen-tip">该影片还没有截图</div>
                <el-button
                  type="primary" size="small" :icon="Camera"
                  :loading="ffBusy === 'screenshot'"
                  :disabled="!canRunFf && ffBusy === ''"
                  @click="onGenerateScreenshots">
                  生成截图
                </el-button>
              </div>
            </template>
            <template v-else>
              <div class="strip-gen">
                <div class="gen-tip">该影片还没有 GIF 动图</div>
                <el-button
                  type="primary" size="small" :icon="Film"
                  :loading="ffBusy === 'gif'"
                  :disabled="!canRunFf && ffBusy === ''"
                  @click="onGenerateGif">
                  生成动图
                </el-button>
              </div>
            </template>
          </div>

          <!-- 生成进度（截图 / 动图 共用） -->
          <div v-if="ffBusy" class="gen-prog">
            <el-progress :percentage="ffProgress" :stroke-width="6" style="flex:1;max-width:320px" />
            <span class="gen-msg">{{ ffMessage }}</span>
          </div>
        </div>
      </section>

      <!-- ===== 右侧信息 400px（对齐原版 InfoGrid） ===== -->
      <aside class="right-pane">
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

              <!-- 文件：原「视频信息」tab 里唯一有实际价值的内容（路径 + 打开文件夹）合并到这里 -->
              <div class="section">
                <div class="sec-title">文件</div>
                <div class="info-grid">
                  <InfoRow label="文件名" :value="fileName" copy @click-copy="onCopyFileName" />
                  <InfoRow label="文件大小" :value="formatSize(currentVideo?.Size)" />
                </div>
                <div class="path-box">
                  <el-input :model-value="currentVideo?.Path" readonly>
                    <template #append>
                      <el-button :icon="FolderOpened" @click="onOpenVideoFolder" title="打开所在文件夹" />
                    </template>
                  </el-input>
                </div>
                <div class="path-actions">
                  <el-button size="small" text :icon="DocumentCopy" @click="onCopyPath">复制路径</el-button>
                  <el-button size="small" text :icon="FolderOpened" @click="onOpenVideoFolder">打开所在文件夹</el-button>
                </div>
                <!-- 分段视频：合并记录只保存了第一段路径，这里列出全部分段供单独播放 -->
                <div v-if="sectionPaths.length > 1" class="sub-sections">
                  <span class="sub-label">分段（{{ sectionPaths.length }}）</span>
                  <el-button
                    v-for="(p, i) in sectionPaths" :key="p"
                    size="small" :type="p === currentVideo?.Path ? 'primary' : 'default'"
                    :title="p" @click="onPlaySection(p)">
                    {{ i + 1 }}
                  </el-button>
                </div>
              </div>

              <!-- 剧情简介 -->
              <div class="section">
                <div class="sec-title">剧情简介</div>
                <el-input v-model="plotText" type="textarea" :rows="4" resize="none" placeholder="暂无简介" @blur="onSavePlot" />
              </div>

              <!-- FFmpeg 工具：截图 / 动图 / 压缩 / 截断 / 媒体信息，全部就地完成，无需回主界面 -->
              <div class="section">
                <div class="sec-title">
                  媒体工具
                  <el-tag v-if="ffmpegOk === false" size="small" type="danger" effect="plain">未检测到 ffmpeg</el-tag>
                </div>
                <div class="ff-tools">
                  <el-button
                    size="small" :icon="Camera"
                    :loading="ffBusy === 'screenshot'" :disabled="!canRunFf"
                    @click="onGenerateScreenshots">
                    {{ hasScreenshot ? '重新生成截图' : '生成截图' }}
                  </el-button>
                  <el-button
                    size="small" :icon="Film"
                    :loading="ffBusy === 'gif'" :disabled="!canRunFf"
                    @click="onGenerateGif">
                    {{ images.gif ? '重新生成动图' : '生成动图' }}
                  </el-button>
                  <el-button size="small" :icon="Coin" :disabled="!canRunFf" @click="onCompress">视频压缩</el-button>
                  <el-button size="small" :icon="Scissor" :disabled="!canRunFf" @click="onTrim">截断片头</el-button>
                  <el-button
                    size="small" :icon="InfoFilled"
                    :loading="loadingVideoInfo" :disabled="!canRunFf"
                    @click="onReadMediaInfo">
                    读取媒体信息
                  </el-button>
                </div>
                <div v-if="ffBusy" class="ff-prog">
                  <el-progress :percentage="ffProgress" :stroke-width="6" />
                  <span class="ff-msg">{{ ffMessage }}</span>
                </div>
                <div v-else-if="!currentVideo?.Path" class="empty-inline">该影片没有本地文件路径，媒体工具不可用</div>
                <div v-else-if="ffmpegOk === false" class="empty-inline">
                  未检测到 ffmpeg，请在「设置 → 通用」中配置 ffmpeg 路径
                </div>
              </div>

              <!-- 媒体信息：依赖 ffmpeg，没有就不占版面；默认收起，点「读取」才解析 -->
              <div class="section">
                <div class="sec-title">
                  媒体信息
                  <el-button
                    size="small" text type="primary" :loading="loadingVideoInfo"
                    @click="toggleMediaInfo">
                    {{ mediaInfoOpen ? '收起' : (hasMediaInfo ? '展开' : '读取') }}
                  </el-button>
                </div>
                <template v-if="mediaInfoOpen">
                  <div v-if="loadingVideoInfo" class="loading-center">
                    <el-icon :size="28" class="loading-anim"><Loading /></el-icon><span>读取媒体信息中...</span>
                  </div>
                  <template v-else-if="hasMediaInfo">
                    <div class="sec-sub">视频</div>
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
                    <div class="sec-sub">音频</div>
                    <div class="info-grid">
                      <InfoRow label="格式" :value="videoInfo?.audioFormat" />
                      <InfoRow label="码率" :value="videoInfo?.audioBitRate" />
                      <InfoRow label="采样率" :value="videoInfo?.audioSamplingRate" />
                      <InfoRow label="声道" :value="videoInfo?.channel" />
                    </div>
                  </template>
                  <div v-else class="empty-inline">未读取到媒体信息（需要 ffmpeg，或文件已被移动 / 删除）</div>
                </template>
              </div>
            </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  ArrowLeftBold, ArrowRightBold, VideoCamera, VideoPlay, StarFilled, User, Plus,
  RefreshRight, EditPen, Close, FolderOpened, Loading, Back as BackToMain,
  DocumentCopy, Calendar, Timer, Camera, Film, Coin, Scissor, InfoFilled,
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import InfoRow from '@/components/common/InfoRow.vue';
import { useApi } from '@/composables/use-api';
import { useCompressDialog } from '@/composables/use-compress-dialog';
import { useTrimDialog } from '@/composables/use-trim-dialog';
import type { VideoItemDetail } from '@/types';
import { VideoUtils } from '@/utils/video.utils';
// 统一播放入口（内置/外部自动选择 + 降级）
import { usePlayer } from '@/composables/use-player';

const route = useRoute();
const router = useRouter();
const { api, hasApi } = useApi();
const player = usePlayer();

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
  // 只改 currentId，加载交给下面的 watch(dataId)，避免双份请求
  if (n !== currentId.value) currentId.value = n;
}

const loading = ref(false);
const syncing = ref(false);
const currentVideo = ref<VideoItemDetail | null>(null);

/* ---------- 图片 ---------- */
/** 0=封面 1=预览图 2=截图 3=GIF 动图（原版是 ExtraImage / ScreenShot 两个 Radio） */
const imageMode = ref<0 | 1 | 2 | 3>(0);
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
      : imageMode.value === 3 ? (images.value.gif ? [images.value.gif] : [])
        : [];
  return src.filter(s => !brokenThumbs.value.has(s));
});

/** 大图区当前显示：封面模式显示海报，否则显示选中的缩略图 */
const computedStage = computed(() => {
  if (imageMode.value === 0) return images.value.big || images.value.small || currentVideo.value?.BigPicUrl || '';
  return thumbList.value[curThumbIdx.value] || images.value.big || '';
});

/** 是否已有截图（决定按钮文案是「生成」还是「重新生成」） */
const hasScreenshot = computed(() => (images.value.screenshot || []).length > 0);

const rating = ref(0);
const plotText = ref('');
const loadingVideoInfo = ref(false);
const videoInfo = ref<any>({});
/** 媒体信息默认收起：依赖 ffmpeg，没有时不占版面，点「读取」才解析 */
const mediaInfoOpen = ref(false);
const hasMediaInfo = computed(() => {
  const v = videoInfo.value || {};
  return Object.keys(v).some(k => v[k] !== undefined && v[k] !== null && v[k] !== '');
});
const neighbors = ref<{ prev: any; next: any }>({ prev: null, next: null });
/** 翻页进度：当前第几部 / 共多少部 */
const navIndex = ref(0);
const navTotal = ref(0);
const jumpText = ref('');

const actorList = computed(() =>
  (currentVideo.value?.ActorList || []).map(name => ({ name, thumb: '' })));

/** 文件名（从 Path 里取，不依赖 ffmpeg） */
const fileName = computed(() => {
  const p = String(currentVideo.value?.Path || '');
  if (!p) return '';
  const seg = p.replace(/\\/g, '/').split('/');
  return seg[seg.length - 1] || p;
});

/** 上一部 / 下一部的番号，直接显示在翻页按钮上，翻之前就知道翻到哪 */
const prevCode = computed(() => String(neighbors.value.prev?.VID || '').trim());
const nextCode = computed(() => String(neighbors.value.next?.VID || '').trim());
const prevTip = computed(() => {
  const n = neighbors.value.prev;
  return n ? `上一部：${n.VID || n.DataID}${n.Title ? `　${n.Title}` : ''}　（← 键）` : '已经是第一部';
});
const nextTip = computed(() => {
  const n = neighbors.value.next;
  return n ? `下一部：${n.VID || n.DataID}${n.Title ? `　${n.Title}` : ''}　（→ 键）` : '已经是最后一部';
});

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
  // 换影片：上一部影片还在跑的截图/GIF 轮询必须停掉，否则进度会串到新影片上
  stopFfPoll();
  ffBusy.value = '';
  ffProgress.value = 0;
  ffMessage.value = '';
  videoInfo.value = {};   // 换影片后旧的 ffmpeg 结果不能留，避免串片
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
    if (mediaInfoOpen.value) void loadVideoInfo();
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
    if (r?.ok && r.data) {
      neighbors.value = { prev: r.data.prev ?? null, next: r.data.next ?? null };
      navIndex.value = Number(r.data.index || 0);
      navTotal.value = Number(r.data.total || 0);
      syncJumpText();
    }
  } catch { /* 导航按钮置灰即可 */ }
}

/** 序号输入框：跟随当前影片同步显示 */
function syncJumpText(): void {
  jumpText.value = navIndex.value ? String(navIndex.value) : '';
}
/** 回车跳转到指定序号（1-based，越界会提示） */
async function onJump(): Promise<void> {
  const n = parseInt(String(jumpText.value || '').trim(), 10);
  if (!n || n === navIndex.value) { syncJumpText(); return; }
  if (navTotal.value && (n < 1 || n > navTotal.value)) {
    ElMessage.warning(`序号需在 1 ~ ${navTotal.value} 之间`);
    syncJumpText();
    return;
  }
  if (!hasApi || !api?.video?.atIndex) { ElMessage.info('当前环境不支持跳转'); syncJumpText(); return; }
  try {
    const r = await api.video.atIndex(String(dataId.value), n);
    if (!r?.ok || !r.data?.DataID) { ElMessage.error('跳转失败：' + (r?.error || '未找到该序号')); syncJumpText(); return; }
    goto({ DataID: r.data.DataID });
  } catch (e: any) {
    ElMessage.error('跳转异常：' + (e?.message || e));
    syncJumpText();
  }
}

/**
 * 媒体信息：折叠式，展开时才调用 ffmpeg 解析一次。
 * 解析结果为空（没装 ffmpeg / 文件已移动）时给出明确说明，不再留一片空白 tab。
 */
async function toggleMediaInfo(): Promise<void> {
  if (mediaInfoOpen.value) { mediaInfoOpen.value = false; return; }
  mediaInfoOpen.value = true;
  if (Object.keys(videoInfo.value || {}).length) return;
  await loadVideoInfo();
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

/* ============================================================
   FFmpeg 媒体工具
   ------------------------------------------------------------
   原先「没有截图」只能回主界面右键批量生成；压缩 / 截断 / GIF 也只在主界面入口。
   这里把 ffmpeg 的全部能力搬进详情页，就地提交后台任务 + 就地轮询进度 + 就地刷新展示。
   ============================================================ */
const compressDlg = useCompressDialog();
const trimDlg = useTrimDialog();

/** null = 还没检测过；true = 可用；false = 不可用 */
const ffmpegOk = ref<boolean | null>(null);
/** 当前本页发起的后台任务类型；'' = 空闲 */
const ffBusy = ref<'' | 'screenshot' | 'gif'>('');
const ffProgress = ref(0);
const ffMessage = ref('');
/** 轮询句柄：换影片 / 卸载时必须清掉，否则会一直打 IPC */
let ffTimer: ReturnType<typeof setInterval> | null = null;

const canRunFf = computed(() =>
  !!currentVideo.value?.Path && ffmpegOk.value !== false && ffBusy.value === '');

/** 当前影片作为任务候选（压缩/截断对话框需要 DataID + Path + 展示信息） */
function ffCandidate(): { DataID: number; VID: string; Title: string; Path: string; Size: number }[] {
  const v = currentVideo.value;
  return [{
    DataID: Number(v?.DataID ?? v?.Id) || 0,
    VID: String(v?.Code || ''),
    Title: String(v?.Title || ''),
    Path: String(v?.Path || ''),
    Size: Number(v?.Size) || 0,
  }];
}

/** 首次用到时做一次环境自检；不可用直接给出可操作的提示，而不是让 ffmpeg 静默失败 */
async function ensureFfmpeg(): Promise<boolean> {
  if (ffmpegOk.value === false) {
    ElMessage.error('未检测到 ffmpeg，请在「设置 → 通用」中配置 ffmpeg 路径');
    return false;
  }
  if (ffmpegOk.value === true) return true;
  if (!hasApi || !api?.ffmpeg?.check) return true;
  try {
    const r: any = await api.ffmpeg.check();
    ffmpegOk.value = !!r?.ok && !!r?.data?.ok;
    if (!ffmpegOk.value) {
      ElMessage.error('ffmpeg 不可用：' + (r?.data?.error || r?.error || '未检测到'));
      return false;
    }
  } catch { return true; }   // 自检接口异常不阻断用户操作
  return true;
}

function stopFfPoll(): void {
  if (ffTimer) { clearInterval(ffTimer); ffTimer = null; }
}

/**
 * 轮询后台任务直到结束。
 * 任务从列表消失也视为结束 —— 只有已完成/失败/取消的任务才会被「清空已完成」清掉。
 */
function trackTask(taskId: string, label: string): Promise<{ ok: boolean; msg: string }> {
  return new Promise((resolve) => {
    let miss = 0;
    const MAX_MISS = 8;                       // 连续 8 次查不到（约 6s）判定为已结束
    const deadline = Date.now() + 15 * 60 * 1000;
    ffProgress.value = 0;
    ffMessage.value = `${label}中…`;
    stopFfPoll();
    ffTimer = setInterval(async () => {
      try {
        if (Date.now() > deadline) { stopFfPoll(); resolve({ ok: false, msg: '任务超时' }); return; }
        const r: any = await api.task.list();
        const t = (r?.data || []).find((x: any) => String(x?.id) === String(taskId));
        if (!t) {
          miss += 1;
          if (miss >= MAX_MISS) { stopFfPoll(); resolve({ ok: true, msg: '' }); }
          return;
        }
        miss = 0;
        ffProgress.value = Math.max(0, Math.min(100, Number(t.progress) || 0));
        ffMessage.value = String(t.message || `${label}中…`);
        const st = Number(t.status);
        if (st >= 2) {
          stopFfPoll();
          // 状态 2=完成 3=失败 4=取消；部分任务不带 success 字段，只要不是 3/4 就算成功
          resolve({ ok: st === 2 && t.success !== false, msg: String(t.message || '') });
        }
      } catch { /* 单次查询失败忽略，等下一次 */ }
    }, 800);
  });
}

/** 生成截图：提交后台任务 → 轮询进度 → 完成后刷新并自动切到「截图」 */
async function onGenerateScreenshots(): Promise<void> {
  if (ffBusy.value) return;
  if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法生成截图'); return; }
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  if (!(await ensureFfmpeg())) return;
  ffBusy.value = 'screenshot';
  try {
    const r: any = await api.ffmpeg.screenshotTask({
      dataId: dataId.value,
      videoPath: String(currentVideo.value.Path),
    });
    if (!r?.ok) { ElMessage.error('截图任务提交失败：' + (r?.error || '未知错误')); return; }
    const res = await trackTask(r.data?.taskId, '生成截图');
    await loadImages();
    if (res.ok) {
      imageMode.value = 2;
      curThumbIdx.value = 0;
      ElMessage.success(`截图已生成（${(images.value.screenshot || []).length} 张）`);
    } else {
      ElMessage.error('生成截图失败：' + (res.msg || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('生成截图异常：' + (e?.message || e));
  } finally {
    ffBusy.value = '';
    ffProgress.value = 0;
    ffMessage.value = '';
  }
}

/** 生成 GIF 动图：同上，完成后自动切到「动图」 */
async function onGenerateGif(): Promise<void> {
  if (ffBusy.value) return;
  if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法生成动图'); return; }
  if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
  if (!(await ensureFfmpeg())) return;
  ffBusy.value = 'gif';
  try {
    const r: any = await api.ffmpeg.gifTask({
      dataId: dataId.value,
      videoPath: String(currentVideo.value.Path),
    });
    if (!r?.ok) { ElMessage.error('GIF 任务提交失败：' + (r?.error || '未知错误')); return; }
    const res = await trackTask(r.data?.taskId, '生成动图');
    await loadImages();
    if (res.ok) {
      imageMode.value = 3;
      curThumbIdx.value = 0;
      ElMessage.success('GIF 动图已生成');
    } else {
      ElMessage.error('生成动图失败：' + (res.msg || '未知错误'));
    }
  } catch (e: any) {
    ElMessage.error('生成动图异常：' + (e?.message || e));
  } finally {
    ffBusy.value = '';
    ffProgress.value = 0;
    ffMessage.value = '';
  }
}

function onCompress(): void {
  if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法压缩'); return; }
  compressDlg.open(ffCandidate());
}

function onTrim(): void {
  if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法截断'); return; }
  trimDlg.open(ffCandidate());
}

/** 读取媒体信息（ffprobe） */
async function onReadMediaInfo(): Promise<void> {
  mediaInfoOpen.value = true;
  await loadVideoInfo();
  if (!hasMediaInfo.value) ElMessage.warning('未读取到媒体信息（需要 ffmpeg，或文件已被移动 / 删除）');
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
  // 统一入口：按设置走内置/外部播放器，内部已处理失败降级与「标记已观看」
  void player.play(currentVideo.value.Path, dataId.value);
}

/**
 * 分段视频：扫描时同番号的分段会合并成一条记录（Path 只指向第一段），
 * 全部分段路径保存在 SubSection 字段里（'|' 分隔，与 C# 原版一致）。
 */
const sectionPaths = computed<string[]>(() => {
  const raw = String((currentVideo.value as any)?.SubSection || '').trim();
  if (!raw) return [];
  return raw.split(/[|;,\u0007]/).map(s => s.trim()).filter(Boolean);
});
function onPlaySection(p: string): void {
  if (!p) return;
  void player.play(p, dataId.value);
}

/* 预览图条：横排展示，把滚轮/触控板的滚动量转成横向滚动 */
const stripRef = ref<any>(null);
function onStripWheel(e: WheelEvent): void {
  const sb: any = stripRef.value;
  const wrap = sb?.wrapRef;
  if (!wrap) return;
  const max = wrap.scrollWidth - wrap.clientWidth;
  if (max <= 2) return;                    // 内容没超出，交给默认行为
  // 触控板横向滚动（deltaX）优先，否则用纵向滚轮量
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  e.preventDefault();
  const next = Math.min(max, Math.max(0, wrap.scrollLeft + delta));
  if (typeof sb.setScrollLeft === 'function') sb.setScrollLeft(next);
  else wrap.scrollLeft = next;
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
async function onCopyPath(): Promise<void> {
  const p = currentVideo.value?.Path || '';
  if (!p) { ElMessage.warning('无路径可复制'); return; }
  try { await navigator.clipboard.writeText(p); ElMessage.success('已复制路径'); }
  catch { ElMessage.info(p); }
}
async function onCopyVid(): Promise<void> {
  const code = currentVideo.value?.Code || '';
  if (!code) return;
  try { await navigator.clipboard.writeText(code); ElMessage.success('已复制番号'); }
  catch { ElMessage.info(code); }
}

/**
 * 键盘翻页 / 快捷键：
 *   ← 上一部、→ 下一部、空格 播放、Esc 关闭
 * 焦点在输入框/文本域（如剧情简介、序号跳转框）或标签弹窗打开时不拦截。
 */
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = String(el.tagName).toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
}
function onGlobalKey(e: KeyboardEvent): void {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (isTypingTarget(e.target)) return;
  if (labelDialogVisible.value) return;   // 标签管理弹窗打开时不抢按键
  switch (e.key) {
    case 'ArrowLeft':
      if (neighbors.value.prev) { e.preventDefault(); onPrev(); }
      break;
    case 'ArrowRight':
      if (neighbors.value.next) { e.preventDefault(); onNext(); }
      break;
    case ' ':
    case 'Spacebar':
      e.preventDefault(); onPlay();
      break;
    case 'Escape':
      e.preventDefault(); void onClose();
      break;
  }
}

let offDetailsNav: (() => void) | undefined;
onMounted(async () => {
  // 订阅主窗口「跨窗口切换影片」指令，复用同一详情窗口实例（不整页重载）
  offDetailsNav = api.window.onDetailsNavigate?.((id: any) => navigateTo(id));
  window.addEventListener('keydown', onGlobalKey);
  await loadDetail();
});
onBeforeUnmount(() => {
  try { offDetailsNav?.() } catch {}
  stopFfPoll();
  window.removeEventListener('keydown', onGlobalKey);
});
// 压缩 / 截断对话框关闭后重载详情：两者都可能替换了源文件（体积、时长、路径会变）
watch(() => compressDlg.visible.value, (v) => { if (!v) void loadDetail(); });
watch(() => trimDlg.visible.value, (v) => { if (!v) void loadDetail(); });
// 路由参数变化（上一部/下一部在本窗口内 replace 路由）→ 更新当前影片
watch(() => route.params.id, (v) => {
  const n = parseId(v);
  if (n && n !== currentId.value) currentId.value = n;
});
// 当前影片变化 → 重新加载详情（翻页按钮 / ← → 键 / 序号跳转 / 跨窗口指令都汇聚到这里）
watch(dataId, (n, o) => { if (n && n !== o) void loadDetail(); });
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
.strip-regen { margin-left:10px; padding:0 6px; height:24px; color:#ccc; }
.strip-regen:hover { color: var(--el-color-primary); }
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
/* 空状态里的就地生成入口：不再要求用户回主界面批量生成 */
.strip-gen { display:flex; flex-direction:column; align-items:center; gap:10px; }
.gen-tip { font-size:12px; color:#888; }
.gen-prog {
  display:flex; align-items:center; gap:10px;
  padding:0 12px 8px; flex-shrink:0;
}
.gen-msg { font-size:11px; color:#999; max-width:320px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }

/* ========== 右侧（对齐原版 InfoGrid） ========== */
.right-pane {
  display:flex; flex-direction:column; min-width:0; min-height:0;
  border-left:1px solid var(--divider-color);
}
.info-scroll { flex:1; min-height:0; height:100%; overflow:auto; }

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
  background: var(--chip-info-bg); display:flex; align-items:center; justify-content:center;
  color:var(--window-muted-fg);
}
.actor-avatar img { width:100%; height:100%; object-fit:cover; }
.actor-name { font-size:13px; line-height:1.2; color:var(--window-fg); }
.info-grid { display:flex; flex-direction:column; gap:6px; }
.sec-sub { font-size:12px; color:var(--window-sub-fg); margin:6px 0 2px; font-weight:600; }
.empty-inline { color:var(--window-muted-fg); font-size:13px; }
.path-box { margin-top:8px; }
.path-actions { display:flex; align-items:center; gap:2px; margin-top:4px; }
.sub-sections { display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:8px; }
.sub-sections .sub-label { font-size:12px; color:var(--window-muted-fg); margin-right:2px; }
.loading-center { display:flex; align-items:center; gap:10px; padding:40px; color:var(--window-muted-fg); justify-content:center; }
.loading-anim { animation:spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.text-ellipsis { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; min-width:0; }

/* ========== 顶部功能栏（返回 / 翻页 / 操作） ========== */
.details-top-bar {
  flex-shrink:0; display:flex; align-items:center; gap:12px;
  padding: 8px 16px; background: var(--tabbar-bg, var(--window-bg));
  border-bottom: 1px solid var(--divider-color); min-height:56px; z-index:10;
}
.tb-side { display:flex; align-items:center; gap:8px; min-width:0; }
.tb-left { flex-shrink:0; }
.tb-right { flex-shrink:0; margin-left:auto; }

/* 翻页器：整体一个分段控件（上一部 | 第 N/M 部 | 下一部），居中 */
.tb-pager {
  flex:1; display:flex; align-items:center; justify-content:center; min-width:0;
}
.pager-group {
  display:flex; align-items:stretch; gap:0;
  background: var(--sidebar-bg);
  border:1px solid var(--divider-color);
  border-radius:10px; padding:3px;
}
.pager-divider {
  width:1px; align-self:stretch; margin:4px 2px;
  background: var(--divider-color); flex-shrink:0;
}
.pager-btn {
  display:flex; align-items:center; gap:7px; padding:6px 14px;
  border:none; border-radius:8px; background:transparent; color: var(--window-fg);
  cursor:pointer; transition: background .15s, color .15s;
  min-width:96px; justify-content:center;
}
.pager-btn:hover:not(.is-disabled) {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.pager-btn.is-disabled { opacity:.4; cursor:not-allowed; }
.pager-btn .pager-text { display:flex; flex-direction:column; align-items:flex-start; line-height:1.25; min-width:0; }
.pager-btn-next .pager-text { align-items:flex-end; }
.pager-main { font-size:13px; font-weight:600; white-space:nowrap; }
.pager-sub {
  font-size:11px; color:var(--window-muted-fg); white-space:nowrap;
  max-width:120px; overflow:hidden; text-overflow:ellipsis;
}

/* 序号框：直接输入序号回车跳转 */
.pager-pos {
  display:flex; align-items:center; gap:6px; font-size:13px;
  color:var(--window-sub-fg); white-space:nowrap; padding:0 6px;
}
.pager-label { color: var(--window-muted-fg); }
.pager-total { color: var(--window-sub-fg); font-weight:500; }
.pager-jump { width:60px; flex-shrink:0; }
.pager-jump :deep(.el-input__inner) { text-align:center; padding:0 4px; }
.pager-jump :deep(.el-input__wrapper) {
  background: var(--window-bg);
  box-shadow: 0 0 0 1px var(--divider-color) inset;
}

/* ===== 媒体工具（FFmpeg 功能按钮） ===== */
.ff-tools { display:flex; flex-wrap:wrap; gap:8px; }
.ff-tools .el-button { margin-left:0; }
.ff-prog { margin-top:10px; }
.ff-msg { display:block; margin-top:4px; font-size:12px; color:var(--window-muted-fg); }

/* ========== 标签管理对话框 ========== */
.label-editor { display:flex; flex-direction:column; gap:16px; }
.label-block { display:flex; flex-direction:column; gap:8px; }
.label-block-title { font-size:12px; font-weight:600; color:var(--window-muted-fg); }
/* 可点选的已有标签：给出手型与 hover 反馈，避免看不出能点 */
.label-pick { cursor:pointer; user-select:none; transition:all .15s ease; }
.label-pick:hover { filter:brightness(1.08); transform:translateY(-1px); }
</style>
