<!--
  视频详情页 DetailsView.vue（对应 Window_Details.xaml）

  【本轮重构】此前该页是「边加功能边堆区块」长出来的，暴露出三类问题：
    1. 布局错乱：VID 大字 / 标题 / 元信息 / 评分被切成互不相干的散块，
       阅读顺序是「番号 → 徽标 → 日期 → 星级 → 标题 → 演员 → 导演…」，
       没有主次，长标题还把星级挤出视口。
    2. 功能重复：截图 / 动图生成在「缩略图带 + 媒体工具」各有一套；
       「读取媒体信息」按钮与独立的「媒体信息」区块是同一件事；
       文件路径后面「打开文件夹」出现两次；顶栏「返回」与「关闭」做的是同一件事。
    3. 点了没反应：导演 / 系列 / 工作室 / 发行商 / 分类 都只弹一句 toast；
       收藏切换只改内存，刷新就没了。

  现在的信息架构（左媒体 / 右信息，职责不交叉）：
    左：舞台（当前大图 + 播放 + 放大）→ 缩略图带（图片来源分段 + 就地生成）
    右：Hero（番号·标题·徽标·元信息·评分·收藏）
        → 演员 → 剧情简介 → 制作信息（含分类 / 标签）→ 文件与工具（含媒体信息）

  生成类入口只保留一处（缩略图带），右侧只留压缩 / 截断这类与图片无关的动作。
-->
<template>
  <div class="details-root">
    <TitleBar
      :title="currentVideo?.Title || currentVideo?.Code || '视频详情'"
      :prevent-close="true"
      @close-click="onClose" />

    <!-- ===== 顶部功能栏：返回 / 翻页 / 操作（「关闭」已去掉，与「返回」重复） ===== -->
    <header class="top-bar">
      <div class="tb-group">
        <button class="tb-btn" type="button" title="返回 (Esc)" @click="onClose">
          <el-icon :size="15"><BackToMain /></el-icon>
          <span>返回</span>
        </button>
      </div>

      <div class="tb-pager">
        <div class="pager-group">
          <button
            class="pager-btn" :class="{ 'is-disabled': !neighbors.prev }"
            :disabled="!neighbors.prev" :title="prevTip" @click="onPrev">
            <el-icon :size="15"><ArrowLeftBold /></el-icon>
            <span class="pager-text">
              <span class="pager-main">上一部</span>
              <span class="pager-sub">{{ prevLabel }}</span>
            </span>
          </button>

          <div class="pager-divider" />

          <div
            class="pager-pos"
            :title="navTotal
              ? `共 ${navTotal} 部，可直接输入序号回车跳转（${navScoped ? '顺序与主窗口列表一致' : '按入库顺序'}）`
              : ''">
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
              <span class="pager-sub">{{ nextLabel }}</span>
            </span>
            <el-icon :size="15"><ArrowRightBold /></el-icon>
          </button>
        </div>
      </div>

      <div class="tb-group tb-right">
        <template v-if="editing">
          <el-button size="small" :icon="Close" @click="cancelEdit">取消</el-button>
          <el-button size="small" type="primary" :icon="Check" :loading="saving" @click="saveEdit">
            保存
          </el-button>
        </template>
        <template v-else>
          <el-button size="small" :icon="RefreshRight" :loading="syncing" @click="onSyncInfo">
            同步信息
          </el-button>
          <el-button size="small" type="primary" :icon="EditPen" @click="startEdit">编辑</el-button>
        </template>
      </div>
    </header>

    <div class="details-body" v-loading="loading">
      <!-- ===== 左侧：媒体舞台 + 缩略图带 ===== -->
      <section class="stage-pane">
        <div class="stage" @dblclick="onOpenImageViewer">
          <!-- :key 让换源时重建 <img>：否则浏览器会一直挂着上一张的位图直到新图解码完成，
               看起来就是「先显示旧的再跳一下」。重建后配合淡入，切换是干净的。 -->
          <img
            v-if="stageUrl"
            :key="stageUrl"
            :src="stageUrl"
            class="stage-img"
            alt=""
            @error="stageUrl = ''" />
          <!-- 清单未到位：既不放图也不放占位 —— 放任何一张都会被下一帧换掉，
               看起来就是「闪一下」。这段时间只保留舞台底色（下面是 loading 遮罩）。 -->
          <div v-else-if="!imagesReady" class="stage-pending" aria-busy="true" />
          <div v-else class="stage-empty">
            <el-icon :size="64"><VideoCamera /></el-icon>
            <p>暂无图片</p>
          </div>

          <!-- 左上角：当前在看哪一类图的第几张（双击可放大） -->
          <div class="stage-meta">
            <span class="stage-kind">{{ currentKindLabel }}</span>
            <span v-if="imageMode !== 0 && thumbList.length" class="stage-idx">
              {{ curThumbIdx + 1 }} / {{ thumbList.length }}
            </span>
          </div>

          <button
            class="stage-zoom" type="button" title="查看大图（也可双击图片）"
            @click.stop="onOpenImageViewer">
            <el-icon :size="15"><ZoomIn /></el-icon>
          </button>

          <button class="play-fab" type="button" title="播放 (Space)" @click.stop="onPlay">
            <el-icon :size="30"><VideoPlay /></el-icon>
          </button>
        </div>

        <div class="strip">
          <div class="strip-head">
            <div class="seg" role="tablist" aria-label="图片来源">
              <button
                v-for="m in imageModes" :key="m.value"
                class="seg-item" :class="{ active: imageMode === m.value, 'is-empty': !m.count }"
                type="button" role="tab" :aria-selected="imageMode === m.value"
                @click="imageMode = m.value">
                {{ m.label }}<span class="seg-count">{{ m.count }}</span>
              </button>
            </div>

            <!-- 生成类入口只此一处（右侧「媒体工具」不再重复放截图 / 动图） -->
            <button
              v-if="canGenerate" class="strip-gen-btn" type="button"
              :disabled="!canRunFf && !ffBusy" :title="genTip"
              @click="onGenerate">
              <el-icon :size="14"><RefreshRight v-if="hasCurrentKind" /><Camera v-else /></el-icon>
              <span>{{ ffBusy ? '生成中…' : genLabel }}</span>
            </button>
          </div>

          <div class="strip-body">
            <el-scrollbar v-if="thumbList.length" ref="stripRef" class="strip-scroll">
              <div class="thumbs" @wheel="onStripWheel">
                <div
                  v-for="(src, i) in thumbList" :key="src + i"
                  class="thumb" :class="{ active: i === curThumbIdx }"
                  @click="onThumbClick(i)"
                  @dblclick="onOpenThumb(src)">
                  <img :src="src" loading="lazy" @error="onThumbError(i)" />
                </div>
              </div>
            </el-scrollbar>

            <div v-else class="strip-empty">
              <template v-if="imageMode === 0">该影片暂无封面，可点右上角「同步信息」获取</template>
              <template v-else-if="imageMode === 1">尚无预览图（刮削时需开启「下载预览图」）</template>
              <template v-else-if="imageMode === 2">该影片还没有截图</template>
              <template v-else>该影片还没有 GIF 动图</template>
              <span v-if="ffmpegOk === false" class="strip-hint">未检测到 ffmpeg，请在「设置 → 通用」中配置</span>
            </div>

            <!-- 生成进度（截图 / 动图 共用） -->
            <div v-if="ffBusy" class="gen-prog">
              <el-progress :percentage="ffProgress" :stroke-width="5" class="gen-bar" />
              <span class="gen-msg">{{ ffMessage }}</span>
            </div>
          </div>
        </div>
      </section>

      <!-- ===== 右侧信息面板 ===== -->
      <aside class="info-pane">
        <el-scrollbar class="info-scroll">
          <div class="info-inner">
            <!-- ① Hero：番号 → 标题 → 徽标 → 元信息 → 评分，一条主阅读线 -->
            <!-- ① Hero：番号 → 标题 → 徽标 → 元信息 → 评分，一条主阅读线。
                 编辑态下这条线原地变成输入框：信息本来就是竖着排好的，
                 再开一个"编辑窗口"只是把同一排字段换个窗口重排一遍。 -->
            <div class="hero" :class="{ 'is-editing': editing }">
              <div class="hero-top">
                <el-input
                  v-if="editing" v-model="draft.VID" class="hero-vid-edit" size="large"
                  placeholder="番号，如 SSNI-001" maxlength="64" />
                <span v-else class="hero-vid text-ellipsis" :title="currentVideo?.Code">
                  {{ currentVideo?.Code || '(无番号)' }}
                </span>
                <button v-if="!editing" class="ghost-btn" type="button" title="复制番号" @click="onCopyVid">
                  <el-icon :size="14"><DocumentCopy /></el-icon>
                </button>
                <button
                  class="fav-btn" :class="{ 'is-on': isFav }" type="button"
                  :title="isFav ? '取消收藏' : '收藏'" @click="onToggleFav">
                  <el-icon :size="17"><StarFilled v-if="isFav" /><Star v-else /></el-icon>
                </button>
              </div>

              <el-input
                v-if="editing" v-model="draft.Title" class="hero-title-edit" type="textarea"
                :rows="2" resize="none" placeholder="影片标题" maxlength="200" />
              <h1 v-else class="hero-title">{{ currentVideo?.Title || '（无标题）' }}</h1>

              <div v-if="stamps.length" class="hero-stamps">
                <el-tag v-for="s in stamps" :key="s.text" :type="s.type" size="small" effect="light">
                  {{ s.text }}
                </el-tag>
              </div>

              <div class="hero-meta">
                <template v-if="editing">
                  <span class="hm-field">
                    <el-icon :size="13"><Calendar /></el-icon>
                    <el-input v-model="draft.ReleaseDate" class="hm-input" size="small" placeholder="YYYY-MM-DD" maxlength="10" />
                  </span>
                  <span class="hm-field">
                    <el-icon :size="13"><Timer /></el-icon>
                    <el-input-number
                      v-model="draft.Duration" class="hm-num" size="small"
                      :min="0" :max="2000" :step="1" controls-position="right" :value-on-clear="0" />
                    <em>分钟</em>
                  </span>
                </template>
                <template v-else>
                  <span v-if="releaseText">
                    <el-icon :size="13"><Calendar /></el-icon>{{ releaseText }}
                  </span>
                  <span v-if="currentVideo?.Duration">
                    <el-icon :size="13"><Timer /></el-icon>{{ currentVideo.Duration }} 分钟
                  </span>
                  <!-- 文件大小不在这里：它属于「文件与工具」，避免出现两次 -->
                  <span v-if="!releaseText && !currentVideo?.Duration" class="muted">
                    暂无发行信息
                  </span>
                </template>
              </div>

              <div class="hero-rate">
                <el-rate v-model="rating" :max="5" allow-half size="large" @change="onRateChange" />
                <span class="rate-text">{{ rating ? rating.toFixed(1) : '未评分' }}</span>
              </div>
            </div>

            <!-- ② 演员 -->
            <DetailsSection title="演员" :count="actorList.length">
              <div v-if="actorList.length" class="actor-row">
                <button
                  v-for="a in actorList" :key="a.name"
                  class="actor-chip" type="button"
                  :title="`查看 ${a.name} 的全部作品`"
                  @click="showSameActor(a)">
                  <span class="actor-avatar" :style="{ '--h': avatarHue(a.name) }">
                    <img v-if="a.thumb" :src="a.thumb" alt="" />
                    <span v-else class="monogram">{{ initials(a.name) }}</span>
                  </span>
                  <span class="actor-name text-ellipsis">{{ a.name }}</span>
                </button>
              </div>
              <p v-else class="muted">暂无演员信息</p>
            </DetailsSection>

            <!-- ③ 剧情简介：默认只读展示，点击就地编辑（blur 自动保存）；
                 进入整页编辑态后并入"保存"，不再边打边发请求 -->
            <DetailsSection title="剧情简介">
              <template #extra>
                <button
                  v-if="!plotEditing && !editing" class="link-btn" type="button" @click="startPlotEdit">
                  {{ plotText ? '编辑' : '添加' }}
                </button>
              </template>
              <el-input
                v-if="editing"
                v-model="draft.Plot" class="plot-edit" type="textarea" :rows="5" resize="none"
                placeholder="填写剧情简介…" />
              <el-input
                v-else-if="plotEditing"
                v-model="plotText" class="plot-edit" type="textarea" :rows="5" resize="none"
                placeholder="填写剧情简介…" @blur="endPlotEdit" />
              <p
                v-else class="plot-view" :class="{ 'is-empty': !plotText }"
                @click="startPlotEdit">
                {{ plotText || '暂无简介，点击添加' }}
              </p>
            </DetailsSection>

            <!-- ④ 制作信息 + 分类 + 标签（统一在一块，避免同一类信息被切成三段） -->
            <DetailsSection title="信息">
              <div class="kv-list">
                <div
                  v-for="r in metaRows" :key="r.key"
                  class="kv" :class="{ 'is-link': !!r.value && !editing, 'is-editing': editing }"
                  :title="r.value && !editing ? `筛选 ${r.label} = ${r.value}` : ''"
                  @click="onMetaClick(r)">
                  <span class="kv-k">{{ r.label }}</span>
                  <el-input
                    v-if="editing" v-model="draft[r.key]" class="kv-input" size="small"
                    :placeholder="r.label" maxlength="120" />
                  <span v-else class="kv-v text-ellipsis">{{ r.value || '—' }}</span>
                </div>
                <!-- 国家/地区：只在编辑态出现（常态下它不属于"制作信息四行"的阅读链） -->
                <div v-if="editing" class="kv is-editing">
                  <span class="kv-k">国家</span>
                  <el-input v-model="draft.Country" class="kv-input" size="small" placeholder="Japan / USA…" maxlength="60" />
                </div>
              </div>

              <div class="sub">
                <div class="sub-title">
                  分类
                  <button v-if="editing" class="link-btn" type="button" @click="startAddGenre">添加</button>
                </div>
                <div v-if="editing">
                  <div v-if="draft.GenreList.length" class="chips">
                    <span v-for="(g, i) in draft.GenreList" :key="g + i" class="chip chip-genre is-edit">
                      {{ g }}
                      <button class="chip-x" type="button" title="移除分类" @click="draft.GenreList.splice(i, 1)">×</button>
                    </span>
                  </div>
                  <p v-else class="muted">暂无分类，点「添加」补上</p>
                  <el-input
                    v-if="addingGenre" ref="genreInputRef" v-model="newGenre" size="small" class="genre-add"
                    placeholder="输入后回车添加，支持逗号分隔" @keyup.enter="addGenre" @blur="cancelAddGenre" />
                </div>
                <div v-else-if="(currentVideo?.GenreList || []).length" class="chips">
                  <button
                    v-for="g in (currentVideo?.GenreList || [])" :key="g"
                    class="chip chip-genre" type="button" :title="`筛选类型 = ${g}`"
                    @click="showSame('Genre', g)">{{ g }}</button>
                </div>
                <p v-else class="muted">暂无分类</p>
              </div>

              <div class="sub">
                <div class="sub-title">
                  我的标签
                  <button class="link-btn" type="button" @click="onAddLabel">管理</button>
                </div>
                <div v-if="(currentVideo?.LabelList || []).length" class="chips">
                  <span v-for="l in (currentVideo?.LabelList || [])" :key="l" class="chip chip-label">
                    {{ l }}
                    <button class="chip-x" type="button" title="移除标签" @click="removeLabel(l)">×</button>
                  </span>
                </div>
                <p v-else class="muted">暂无标签</p>
              </div>
            </DetailsSection>

            <!-- ⑤ 文件与工具：路径 / 分段 / 压缩 / 截断 / 媒体信息（默认展开，媒体信息默认收起） -->
            <DetailsSection title="文件与工具" collapsible>
              <div class="kv-list">
                <div class="kv">
                  <span class="kv-k">文件名</span>
                  <span class="kv-v text-ellipsis" :title="fileName">{{ fileName || '—' }}</span>
                  <button class="ghost-btn" type="button" title="复制文件名" @click="onCopyFileName">
                    <el-icon :size="13"><DocumentCopy /></el-icon>
                  </button>
                </div>
                <div class="kv">
                  <span class="kv-k">大小</span>
                  <span class="kv-v">{{ currentVideo?.Size ? formatSize(currentVideo.Size) : '—' }}</span>
                </div>
              </div>

              <div class="path-row">
                <el-input :model-value="currentVideo?.Path" readonly class="path-input" />
              </div>
              <div class="file-actions">
                <el-button size="small" :icon="DocumentCopy" @click="onCopyPath">复制路径</el-button>
                <el-button size="small" :icon="FolderOpened" @click="onOpenVideoFolder">打开文件夹</el-button>
                <el-button size="small" :icon="Coin" :disabled="!canRunFf" @click="onCompress">压缩</el-button>
                <el-button size="small" :icon="Scissor" :disabled="!canRunFf" @click="onTrim">截断片头</el-button>
              </div>

              <!-- 分段视频：记录里的 Path 只指向第一段，全部分段列在这里供单独播放 -->
              <div v-if="sectionPaths.length > 1" class="sub">
                <div class="sub-title">分段（{{ sectionPaths.length }}）</div>
                <div class="chips">
                  <button
                    v-for="(p, i) in sectionPaths" :key="p"
                    class="chip" :class="{ 'is-current': p === currentVideo?.Path }"
                    type="button" :title="p" @click="onPlaySection(p)">
                    第 {{ i + 1 }} 段
                  </button>
                </div>
              </div>

              <div class="sub">
                <button class="mi-toggle" type="button" @click="toggleMediaInfo">
                  <span>媒体信息</span>
                  <el-icon :size="13" :class="{ 'is-open': mediaInfoOpen }" class="mi-arrow">
                    <ArrowRightBold />
                  </el-icon>
                </button>

                <div v-if="mediaInfoOpen" class="mi-body">
                  <div v-if="loadingVideoInfo" class="mi-loading">
                    <el-icon :size="20" class="is-spinning"><Loading /></el-icon>
                    <span>读取中…</span>
                  </div>
                  <template v-else-if="hasMediaInfo">
                    <div class="sub-title">视频</div>
                    <div class="kv-list">
                      <div class="kv"><span class="kv-k">格式</span><span class="kv-v">{{ videoInfo?.format || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">时长</span><span class="kv-v">{{ videoInfo?.duration || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">分辨率</span><span class="kv-v">{{ videoInfo?.resolution || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">帧率</span><span class="kv-v">{{ videoInfo?.frameRate || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">码率</span><span class="kv-v">{{ videoInfo?.bitRate || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">位深</span><span class="kv-v">{{ videoInfo?.bitDepth || '—' }}</span></div>
                    </div>
                    <div class="sub-title">音频</div>
                    <div class="kv-list">
                      <div class="kv"><span class="kv-k">格式</span><span class="kv-v">{{ videoInfo?.audioFormat || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">码率</span><span class="kv-v">{{ videoInfo?.audioBitRate || '—' }}</span></div>
                      <div class="kv"><span class="kv-k">声道</span><span class="kv-v">{{ videoInfo?.channel || '—' }}</span></div>
                    </div>
                  </template>
                  <p v-else class="muted">
                    {{ currentVideo?.Path ? '未读取到媒体信息（需要 ffmpeg，或文件已被移动 / 删除）' : '该影片没有本地文件路径' }}
                  </p>
                </div>
              </div>

              <p v-if="ffmpegOk === false" class="muted">未检测到 ffmpeg，压缩与截断不可用</p>
            </DetailsSection>
          </div>
        </el-scrollbar>
      </aside>
    </div>

    <!-- 标签管理：已有标签点选复用 + 新建，避免同一标签被打出多种写法 -->
    <el-dialog v-model="labelDialogVisible" title="管理标签" width="460px" append-to-body>
      <div class="label-editor">
        <div class="label-block">
          <div class="label-block-title">当前标签</div>
          <el-space wrap>
            <el-tag
              v-for="l in pendingLabels" :key="l" size="small" closable
              @close="dropPendingLabel(l)">{{ l }}</el-tag>
            <span v-if="!pendingLabels.length" class="muted">暂无标签，可从下方已有标签点选或新建</span>
          </el-space>
        </div>

        <div v-if="allLabels.length" class="label-block">
          <div class="label-block-title">已有标签（点击添加，数字为使用该标签的影片数）</div>
          <el-space wrap>
            <el-tag
              v-for="item in allLabels" :key="item.name" size="small" class="label-pick"
              :type="pendingLabels.includes(item.name) ? 'info' : 'success'" effect="plain"
              @click="pickLabel(item.name)">{{ item.name }} · {{ item.count }}</el-tag>
          </el-space>
        </div>

        <div class="label-block">
          <div class="label-block-title">新建标签</div>
          <el-input
            v-model="newLabelText" size="small"
            placeholder="输入标签名后回车添加，支持逗号分隔多个"
            @keyup.enter="addNewLabel" />
        </div>
      </div>
      <template #footer>
        <el-button size="small" @click="labelDialogVisible = false">取消</el-button>
        <el-button size="small" type="primary" :loading="savingLabels" @click="saveLabels">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  ArrowLeftBold, ArrowRightBold, VideoCamera, VideoPlay, Star, StarFilled,
  RefreshRight, EditPen, Back as BackToMain, DocumentCopy, Calendar, Timer,
  Camera, Coin, Scissor, FolderOpened, Loading, ZoomIn, Check, Close,
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import DetailsSection from '@/components/details/DetailsSection.vue';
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
/**
 * 图片清单是否已就绪。
 * 【修复】默认展示是「有预览图就先看预览图」，但清单是异步来的：
 * 在此之前 imageMode 停在 0（封面）→ 大图区先把封面渲染出来，清单到达后再换成预览图。
 * 浏览器在新图解码完成前会继续显示旧位图，于是用户看到「闪一下封面」。
 * 有了这道闸门，清单到位前大图区根本不渲染图片，切换也就无从闪起。
 */
const imagesReady = ref(false);

/**
 * 封面可用地址：本地大图 → 本地小图 → 库内记录的大图（本地优先）→ 小图。
 *
 * 【修复】此前「封面」段只统计 images.big / images.small（磁盘上现成的文件），
 * 而大图区还会回退 currentVideo.BigPicUrl —— 于是「上方明明显示着封面、外面列表也看得到，
 * 段上的数字却是 0」。计数与展示必须同源，这里统一成一个 computed。
 */
const coverSrc = computed(() =>
  images.value.big
  || images.value.small
  || String(currentVideo.value?.BigPicUrl || '').trim()
  || String(currentVideo.value?.SmallPicUrl || '').trim()
  || '');

const thumbList = computed(() => {
  // 封面模式下也把封面放进缩略图带（只有一张）。
  // 此前封面模式 thumbList 恒为空 → 底部永远挂着「该影片暂无封面」的提示，
  // 可大图区明明显示着封面，自相矛盾。
  const src = imageMode.value === 0 ? (coverSrc.value ? [coverSrc.value] : [])
    : imageMode.value === 1 ? images.value.extra
      : imageMode.value === 2 ? images.value.screenshot
        : imageMode.value === 3 ? (images.value.gif ? [images.value.gif] : [])
          : [];
  return src.filter(s => !brokenThumbs.value.has(s));
});

/** 大图区当前显示：封面模式显示海报，否则显示选中的缩略图 */
const computedStage = computed(() => {
  if (imageMode.value === 0) return coverSrc.value;
  return thumbList.value[curThumbIdx.value] || coverSrc.value;
});

/** 分段控件：每类图带自己的张数，空类别一眼可见（不必切过去才知道有没有） */
const imageModes = computed(() => ([
  { value: 0 as const, label: '封面', count: coverSrc.value ? 1 : 0 },
  { value: 1 as const, label: '预览图', count: images.value.extra.length },
  { value: 2 as const, label: '截图', count: images.value.screenshot.length },
  { value: 3 as const, label: '动图', count: images.value.gif ? 1 : 0 },
]));
const currentKindLabel = computed(() => {
  const m = imageModes.value.find(x => x.value === imageMode.value);
  return m ? m.label : '';
});
/** 生成类入口只在截图 / 动图两类下出现（封面、预览图来自刮削，不是本地生成的） */
const canGenerate = computed(() => imageMode.value === 2 || imageMode.value === 3);
const hasCurrentKind = computed(() =>
  imageMode.value === 2 ? (images.value.screenshot.length > 0) : !!images.value.gif);
const genLabel = computed(() => {
  if (imageMode.value === 2) return images.value.screenshot.length ? '重新生成' : '生成截图';
  if (imageMode.value === 3) return images.value.gif ? '重新生成' : '生成动图';
  return '';
});
const genTip = computed(() => {
  if (!currentVideo.value?.Path) return '该影片没有本地文件路径';
  if (ffmpegOk.value === false) return '未检测到 ffmpeg，请在「设置 → 通用」中配置';
  return genLabel.value;
});
function onGenerate(): void {
  if (imageMode.value === 2) void onGenerateScreenshots();
  else if (imageMode.value === 3) void onGenerateGif();
}

const rating = ref(0);
const plotText = ref('');
/** 简介：默认只读，点击就地编辑（避免一进详情就看到一排可输入框） */
const plotEditing = ref(false);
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
/** 翻页顺序是否跟随主窗口网格（false = 无列表上下文，回退为入库顺序） */
const navScoped = ref(false);
const jumpText = ref('');

const actorList = computed(() =>
  (currentVideo.value?.ActorList || []).map(name => ({ name, thumb: '' })));

const isFav = computed(() => !!currentVideo.value?.IsFavorite);

/** Hero 徽标：HD / 中字 / 码制，收藏单独做按钮（要能一键切换，标签戳做不到） */
const stamps = computed<{ text: string; type: 'success' | 'info' | 'warning' | 'danger' }[]>(() => {
  const v = currentVideo.value;
  if (!v) return [];
  const out: { text: string; type: 'success' | 'info' | 'warning' | 'danger' }[] = [];
  if (v.IsHD) out.push({ text: 'HD', type: 'warning' });
  if (v.HasSubtitleCn) out.push({ text: '中字', type: 'success' });
  if (v.VideoType === 1) out.push({ text: '无码', type: 'danger' });
  else if (v.VideoType === 2) out.push({ text: '有码', type: 'info' });
  else if (v.VideoType === 3) out.push({ text: '欧美', type: 'warning' });
  return out;
});

/** 制作信息四行：导演 / 系列 / 工作室 / 发行商，值非空即可点着跳主窗口筛选 */
const metaRows = computed(() => {
  const v = currentVideo.value;
  return [
    { key: 'Director', label: '导演', value: v?.Director || '' },
    { key: 'Series', label: '系列', value: v?.Series || '' },
    { key: 'Studio', label: '工作室', value: v?.Studio || '' },
    { key: 'Publisher', label: '发行商', value: v?.Publisher || '' },
  ];
});

/** 文件名（从 Path 里取，不依赖 ffmpeg） */
const fileName = computed(() => {
  const p = String(currentVideo.value?.Path || '');
  if (!p) return '';
  const seg = p.replace(/\\/g, '/').split('/');
  return seg[seg.length - 1] || p;
});
const releaseText = computed(() => formatDate(currentVideo.value?.ReleaseDate));

/**
 * 上一部 / 下一部的副标题：优先番号，没有番号就退回 #DataID。
 *
 * 【修复】此前写法是 `prevCode || '已是第一部'`，而 prevCode 取自邻居的 VID：
 * 库里有 27% 的影片（未刮削 / 欧美的）VID 为空，于是「邻居明明存在、按钮也能点」，
 * 文案却显示「已是第一部」；上下两部都无番号时还会**同时**显示
 * 「已是第一部 + 已是最后一部」。判断必须基于「邻居是否存在」，不是「番号是否为空」。
 */
function neighborLabel(n: any, endText: string): string {
  if (!n) return endText;
  const vid = String(n?.VID || '').trim();
  if (vid) return vid;
  const id = Number(n?.DataID || 0);
  return id ? `#${id}` : '（无番号）';
}
const prevLabel = computed(() => neighborLabel(neighbors.value.prev, '已是第一部'));
const nextLabel = computed(() => neighborLabel(neighbors.value.next, '已是最后一部'));
const prevTip = computed(() => {
  const n = neighbors.value.prev;
  if (!n) return '已经是第一部';
  const t = String(n.Title || '').trim();
  return `上一部：${prevLabel.value}${t ? `　${t}` : ''}　（← 键）${scopeNote.value}`;
});
const nextTip = computed(() => {
  const n = neighbors.value.next;
  if (!n) return '已经是最后一部';
  const t = String(n.Title || '').trim();
  return `下一部：${nextLabel.value}${t ? `　${t}` : ''}　（→ 键）${scopeNote.value}`;
});
/**
 * 翻页顺序来源说明：
 * scoped=true 表示顺序来自主窗口网格当前的排序 + 筛选（翻页与列表里看到的下一个一致）；
 * false 表示没有可用的列表上下文（例如从演员窗口打开详情），回退为「同库按入库顺序」。
 */
const scopeNote = computed(() => (navScoped.value ? '' : '　·　按入库顺序'));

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

/** 演员头像没有图时用首字做 monogram，色相由名字派生（同一个人每次打开颜色一致） */
function avatarHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}
function initials(name: string): string {
  const t = String(name || '').trim();
  return t ? t.slice(0, 1).toUpperCase() : '?';
}

/* ---------- 加载 ---------- */
/** 加载令牌：连续翻页（按住方向键）时，旧请求的响应必须丢弃，否则会把上一部的数据写回界面 */
let loadToken = 0;

async function loadDetail(): Promise<void> {
  const token = ++loadToken;
  const id = String(dataId.value);
  loading.value = true;
  curThumbIdx.value = 0;
  brokenThumbs.value = new Set();
  plotEditing.value = false;
  // 换影片必须退出就地编辑：草稿属于上一部，留着会把它的值写进这一部
  if (editing.value) cancelEdit();
  // 换影片：先清空上一部的图片清单（否则加载失败时会残留上一部的图，串片）；
  // 图片来源也先回到封面，等清单到位后再按「有预览图先看预览图」重新选
  images.value = { big: '', small: '', extra: [], screenshot: [], gif: '' };
  imageMode.value = 0;
  imagesReady.value = false;   // 清单未到位前不渲染大图，避免先闪一张封面
  // 换影片：上一部影片还在跑的截图/GIF 轮询必须停掉，否则进度会串到新影片上
  stopFfPoll();
  ffBusy.value = '';
  ffProgress.value = 0;
  ffMessage.value = '';
  videoInfo.value = {};   // 换影片后旧的 ffmpeg 结果不能留，避免串片
  mediaInfoOpen.value = false;
  try {
    if (hasApi) {
      const r = await api.video.get(id);
      if (token !== loadToken) return;   // 已经被更新的加载取代
      if (r?.ok && r.data) {
        // DB 返回的是 flat Video 对象 → 必须经 VideoUtils.toViewModel 转 VideoItemDetail，
        // 否则 ActorList/GenreList/LabelList/Code 等展示字段全是 undefined
        currentVideo.value = VideoUtils.toViewModel(r.data as any);
        // 标记「最近观看」：打开详情即视为已浏览，写入 ViewDate（侧栏「最近观看」依赖该字段）
        if (hasApi) void api.video?.markWatched?.(id).catch(() => {});
      } else if (r && !r.ok) {
        ElMessage.error('加载视频详情失败：' + (r.error || '未知错误'));
      }
    }
    const rawRating = Number(currentVideo.value?.Rating ?? 0);
    rating.value = rawRating > 5 ? rawRating / 2 : (isNaN(rawRating) ? 0 : rawRating);
    plotText.value = (currentVideo.value as any)?.raw?.Plot || '';
    await Promise.all([loadImages(token), loadNeighbors(token)]);
    if (token !== loadToken) return;
    // 默认展示：优先预览图（列表里已经看过封面了，进详情要看更有信息量的一组），
    // 没有预览图才回落到封面
    imageMode.value = images.value.extra.length ? 1 : 0;
    curThumbIdx.value = 0;
  } finally {
    // 与上面的 imageMode 同处一帧提交：闸门一开，大图区直接就是最终要显示的那张
    if (token === loadToken) { imagesReady.value = true; loading.value = false; }
  }
}

async function loadImages(token?: number): Promise<void> {
  if (!hasApi || !api?.video?.images) return;
  const id = String(dataId.value);
  try {
    const r = await api.video.images(id);
    if (token != null && token !== loadToken) return;
    if (String(dataId.value) !== id) return;   // 期间又翻页了，丢弃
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

async function loadNeighbors(token?: number): Promise<void> {
  if (!hasApi || !api?.video?.neighbors) return;
  const id = String(dataId.value);
  try {
    const r = await api.video.neighbors(id);
    if (token != null && token !== loadToken) return;
    if (String(dataId.value) !== id) return;   // 期间又翻页了，丢弃（否则翻页按钮会指向上一部）
    if (r?.ok && r.data) {
      neighbors.value = { prev: r.data.prev ?? null, next: r.data.next ?? null };
      navIndex.value = Number(r.data.index || 0);
      navTotal.value = Number(r.data.total || 0);
      navScoped.value = r.data.scoped !== false;   // 只有显式 false 才是「回退到入库顺序」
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
 * 解析结果为空（没装 ffmpeg / 文件已移动）时给出明确说明，不再留一片空白。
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
   截图 / 动图 的生成入口在缩略图带（就地提交后台任务 + 就地轮询 + 完成后自动切换展示）；
   压缩 / 截断 与图片无关，留在右侧「文件与工具」里。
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

/* ============================================================
   就地编辑
   ------------------------------------------------------------
   原先「编辑」会 router.push 到 EditView —— 那是一个把同一批字段重新排一遍的
   独立窗口：改完还要关窗、回来再确认。三步里没有一步产生新信息，只增加了一次
   上下文切换。现在直接在已经排版好的信息上改，改完原地落库并刷新。

   只把**改动过的字段**放进 payload：video:update 会顺手刷新 UpdateDate，
   全量提交会让「碰了一下标题」看起来像整条记录被重写过。
   ============================================================ */
const editing = ref(false);
const saving = ref(false);
const draft = ref<Record<string, any>>({});
/** 进入编辑态时的初始快照：用来比对出「到底改了哪几个字段」 */
let draftBase: Record<string, any> = {};

function startEdit(): void {
  const v = currentVideo.value;
  if (!v) { ElMessage.warning('影片尚未加载完成'); return }
  const raw: any = (v as any).raw || {};
  draft.value = {
    VID: String(v.Code || ''),
    Title: String(v.Title || ''),
    Plot: String(raw.Plot ?? plotText.value ?? ''),
    ReleaseDate: formatDate(raw.ReleaseDate ?? v.ReleaseDate ?? ''),
    Duration: Number(raw.Duration ?? v.Duration ?? 0) || 0,
    Director: String(v.Director || ''),
    Series: String(v.Series || ''),
    Studio: String(v.Studio || ''),
    Publisher: String(v.Publisher || ''),
    Country: String(raw.Country || ''),
    GenreList: [...(v.GenreList || [])],
  };
  draftBase = JSON.parse(JSON.stringify(draft.value));
  editing.value = true;
}

function cancelEdit(): void {
  editing.value = false;
  addingGenre.value = false;
  newGenre.value = '';
}

async function saveEdit(): Promise<void> {
  if (!hasApi) { ElMessage.warning('当前环境不支持保存'); return }
  const d = draft.value;
  const b = draftBase;
  const payload: Record<string, any> = {};
  const s = (x: any): string => String(x ?? '').trim();

  if (s(d.VID) !== s(b.VID)) payload.VID = s(d.VID);
  if (s(d.Title) !== s(b.Title)) payload.Title = s(d.Title);
  if (s(d.Plot) !== s(b.Plot)) payload.Plot = s(d.Plot);
  if (s(d.ReleaseDate) !== s(b.ReleaseDate)) payload.ReleaseDate = s(d.ReleaseDate);
  if (Number(d.Duration) !== Number(b.Duration)) payload.Duration = Number(d.Duration) || 0;
  if (s(d.Director) !== s(b.Director)) payload.Director = s(d.Director);
  if (s(d.Series) !== s(b.Series)) payload.Series = s(d.Series);
  if (s(d.Studio) !== s(b.Studio)) payload.Studio = s(d.Studio);
  if (s(d.Publisher) !== s(b.Publisher)) payload.Publisher = s(d.Publisher);
  if (s(d.Country) !== s(b.Country)) payload.Country = s(d.Country);
  const gNow = (d.GenreList || []).map(s).filter(Boolean).join(',');
  const gOld = (b.GenreList || []).map(s).filter(Boolean).join(',');
  if (gNow !== gOld) payload.Genre = gNow;

  if (!Object.keys(payload).length) {
    ElMessage.info('没有改动');
    editing.value = false;
    return
  }

  saving.value = true;
  try {
    const r: any = await api.video.update(String(dataId.value), payload);
    if (r && r.ok === false) {
      ElMessage.error('保存失败：' + (r?.error || '未知错误'));
      return
    }
    ElMessage.success('已保存');
    // 简介是本页单独维护的 ref，落库后同步回展示态，避免退出编辑又变回旧文字
    if (payload.Plot !== undefined) plotText.value = payload.Plot;
    editing.value = false;
    addingGenre.value = false;
    await loadDetail();
  } catch (e: any) {
    ElMessage.error('保存异常：' + (e?.message || e));
  } finally {
    saving.value = false;
  }
}

/** 只读态点导演/系列/…= 筛选同类；编辑态下同一次点击落到输入框，不做跳转 */
function onMetaClick(r: { key: string; value: string }): void {
  if (editing.value) return;
  showSame(r.key, r.value);
}

/* ---- 分类增删（仅编辑态） ---- */
const addingGenre = ref(false);
const newGenre = ref('');
const genreInputRef = ref<any>(null);
function startAddGenre(): void {
  addingGenre.value = true;
  void nextTick(() => genreInputRef.value?.focus?.());
}
function addGenre(): void {
  const raw = String(newGenre.value || '').trim();
  for (const part of raw.split(/[,，、]/)) {
    const t = part.trim();
    if (t && !draft.value.GenreList.includes(t)) draft.value.GenreList.push(t);
  }
  cancelAddGenre();
}
function cancelAddGenre(): void { addingGenre.value = false; newGenre.value = ''; }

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

/** 收藏：此前只改内存，刷新就丢；现在走 video:toggleFavorite 落库，失败回滚 */
async function onToggleFav(): Promise<void> {
  const v = currentVideo.value;
  if (!v) return;
  const next = !isFav.value;
  v.IsFavorite = next;                       // 乐观更新：点了立刻有反馈
  if (!hasApi || !api?.video?.toggleFavorite) return;
  try {
    const r = await api.video.toggleFavorite(String(dataId.value), next);
    if (r && r.ok === false) {
      v.IsFavorite = !next;
      ElMessage.error('收藏保存失败：' + ((r as any)?.error || '未知错误'));
    }
  } catch (e: any) {
    v.IsFavorite = !next;
    ElMessage.error('收藏保存异常：' + (e?.message || e));
  }
}

function startPlotEdit(): void { plotEditing.value = true; }
function endPlotEdit(): void {
  plotEditing.value = false;
  void onSavePlot();
}
async function onSavePlot(): Promise<void> {
  if (!hasApi) return;
  try { await api.video.update(String(dataId.value), { Plot: plotText.value }); } catch { /* 忽略 */ }
}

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

/**
 * 点击导演 / 系列 / 工作室 / 发行商 / 类型 → 通知主窗口按该值筛选。
 * 此前只弹一句 toast，点了等于没点；详情窗口是独立渲染进程，
 * 只能由主进程转发（detail:filter → nav:filter）。
 */
function showSame(kind: string, value: string | undefined): void {
  const v = String(value || '').trim();
  if (!v) return;
  if (hasApi && api?.window?.showFilterFromDetail) {
    api.window.showFilterFromDetail({ kind, value: v });
    return;
  }
  ElMessage.info(`筛选同类：${kind} = ${v}`);
}
function showSameActor(a: { name: string }): void {
  // 演员多走一步：主进程会解析 ActorID，能用精确筛选就不用模糊搜索
  if (hasApi && api?.window?.showActorFromDetail) {
    api.window.showActorFromDetail(a.name);
  } else {
    showSame('Actor', a.name);
  }
}
function onOpenImageViewer(): void {
  router.push({ name: 'ImageViewer', query: { src: stageUrl.value || computedStage.value } });
}
function onOpenVideoFolder(): void {
  if (hasApi && currentVideo.value) api.videoOps.openPath(0, String(currentVideo.value.DataID ?? currentVideo.value.Id));
}
function onCopyFileName(): void {
  const n = fileName.value;
  if (!n) return;
  navigator.clipboard?.writeText(n).then(() => ElMessage.success('已复制文件名')).catch(() => ElMessage.info(n));
}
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
  // 编辑态下 Ctrl/Cmd+Enter 是「保存」——标题是多行输入，单靠 Enter 会被换行吃掉，
  // 所以保存必须带修饰键。它是唯一允许带修饰键的快捷键，因此先单独放行。
  const saveCombo = editing.value && e.key === 'Enter' && (e.ctrlKey || e.metaKey);
  if (!saveCombo && (e.metaKey || e.ctrlKey || e.altKey)) return;
  if (!saveCombo && isTypingTarget(e.target)) return;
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
      // 正在编辑简介时，Esc 先退出编辑，不关窗口
      if (plotEditing.value) { plotEditing.value = false; void onSavePlot(); break; }
      // 整页编辑态：Esc 先放弃这次编辑（关窗是更重的操作，不该抢在前面）
      if (editing.value) { e.preventDefault(); cancelEdit(); break; }
      e.preventDefault(); void onClose();
      break;
    case 'Enter':
      // Ctrl/Cmd+Enter = 保存（多行标题里单靠 Enter 会与换行冲突）
      if (editing.value && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void saveEdit(); }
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
// 大图区跟随模式/选中项（清单未就绪时保持空白，不再先渲染封面再换源）
watch([computedStage, imageMode, imagesReady], ([v]) => {
  stageUrl.value = imagesReady.value ? (v || '') : '';
}, { immediate: true });
// 切换图片类别回到第一张，避免从「第 7 张截图」切到封面时索引越界显示错图
watch(imageMode, () => { curThumbIdx.value = 0; });
// 进入编辑态后自动聚焦，少一次点击
watch(plotEditing, async (v) => {
  if (!v) return;
  await nextTick();
  const ta = document.querySelector('.plot-edit textarea') as HTMLTextAreaElement | null;
  ta?.focus();
});
</script>

<style scoped>
.details-root {
  width: 100%; height: 100%; flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: var(--window-bg); color: var(--window-fg); overflow: hidden;
}
.details-body {
  flex: 1; min-width: 0; min-height: 0;
  /* 左舞台自适应、右信息栏 320~400px：窗口 1000px 时仍保持左右布局
     （此前这里写的是固定 420px + 1180px 断点，而详情窗口默认宽 1000px，
      一打开就掉进竖排分支，整页挤成一团 —— 断点必须小于窗口默认宽度） */
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(320px, 400px);
  overflow: hidden;
}

/* ============================================================
   顶部功能栏：左（返回）/ 中（翻页）/ 右（操作）
   ============================================================ */
.top-bar {
  flex-shrink: 0; display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  background: var(--tabbar-bg, var(--window-bg));
  border-bottom: 1px solid var(--divider-color);
  min-height: 48px;
}
.tb-group { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.tb-right { margin-left: auto; }
.tb-btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 30px; padding: 0 10px;
  border: 1px solid var(--divider-color); border-radius: var(--r-md);
  background: var(--window-bg); color: var(--window-sub-fg);
  font-size: var(--fs-base); cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}
.tb-btn:hover {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
  color: var(--el-color-primary);
}

/* 翻页器：整体一个分段控件（上一部 | 第 N/M 部 | 下一部），居中 */
.tb-pager { flex: 1; display: flex; align-items: center; justify-content: center; min-width: 0; }
.pager-group {
  display: flex; align-items: stretch;
  background: var(--sidebar-bg);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg); padding: 3px;
}
.pager-divider {
  width: 1px; align-self: stretch; margin: 5px 2px;
  background: var(--divider-color); flex-shrink: 0;
}
.pager-btn {
  display: flex; align-items: center; gap: var(--sp-2); padding: 4px var(--sp-3);
  border: none; border-radius: var(--r-md); background: transparent; color: var(--window-fg);
  cursor: pointer; min-width: 88px; justify-content: center;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.pager-btn:hover:not(.is-disabled) {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.pager-btn.is-disabled { opacity: .4; cursor: not-allowed; }
.pager-btn .pager-text { display: flex; flex-direction: column; align-items: flex-start; line-height: 1.25; min-width: 0; }
.pager-btn-next .pager-text { align-items: flex-end; }
.pager-main { font-size: var(--fs-base); font-weight: var(--fw-semibold); white-space: nowrap; }
.pager-sub {
  font-size: var(--fs-2xs); color: var(--window-muted-fg); white-space: nowrap;
  max-width: 108px; overflow: hidden; text-overflow: ellipsis;
}
.pager-pos {
  display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-base);
  color: var(--window-sub-fg); white-space: nowrap; padding: 0 var(--sp-2);
}
.pager-label { color: var(--window-muted-fg); }
.pager-jump { width: 56px; flex-shrink: 0; }
.pager-jump :deep(.el-input__inner) { text-align: center; padding: 0 4px; }
.pager-jump :deep(.el-input__wrapper) {
  background: var(--window-bg);
  box-shadow: 0 0 0 1px var(--divider-color) inset;
}

/* ============================================================
   左侧：媒体舞台 + 缩略图带
   ============================================================ */
.stage-pane {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  background: #000;
}
.stage {
  flex: 1; min-height: 0; position: relative;
  display: flex; align-items: center; justify-content: center; overflow: hidden;
  /* 中心极淡提亮，让封面像被照亮，避免纯黑背景的平板感 */
  background: radial-gradient(circle at 50% 42%, #151515 0%, #050505 100%);
}
.stage-img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  /* 换源淡入：本地图解码极快，这一下几乎只起「确认换了」的作用，
     但能盖掉解码完成那一帧的硬切，观感上是一次换片而不是一次跳动 */
  animation: ds-fade-in var(--dur-base) var(--ease-decelerate) backwards;
}
/* 待加载：占据整块但不可见（不画图标、不画骨架 —— 任何可见内容都会变成一次闪烁） */
.stage-pending { position: absolute; inset: 0; }
.stage-empty { color: var(--window-muted-fg); text-align: center; }
.stage-empty p { margin: var(--sp-3) 0 0; font-size: var(--fs-base); }

/* 左上角浮层：当前类别 + 序号（数字很轻，不抢封面） */
.stage-meta {
  position: absolute; top: var(--sp-3); left: var(--sp-3);
  display: flex; align-items: center; gap: var(--sp-2);
  padding: 4px 10px; border-radius: var(--r-full);
  background: rgba(0, 0, 0, .42);
  backdrop-filter: blur(6px);
  color: rgba(255, 255, 255, .82);
  font-size: var(--fs-2xs);
  letter-spacing: var(--ls-wide);
  pointer-events: none;
}
.stage-kind { font-weight: var(--fw-semibold); }
.stage-idx { color: rgba(255, 255, 255, .55); font-variant-numeric: tabular-nums; }

.stage-zoom {
  position: absolute; top: var(--sp-3); right: var(--sp-3);
  width: 30px; height: 30px; border-radius: var(--r-md);
  display: inline-flex; align-items: center; justify-content: center;
  border: none; cursor: pointer;
  background: rgba(0, 0, 0, .42);
  backdrop-filter: blur(6px);
  color: rgba(255, 255, 255, .8);
  transition: background var(--dur-fast) var(--ease-standard), transform var(--dur-base) var(--ease-spring);
}
.stage-zoom:hover { background: rgba(0, 0, 0, .62); transform: scale(1.06); }

.play-fab {
  position: absolute; right: var(--sp-6); bottom: var(--sp-6);
  width: 60px; height: 60px; border-radius: var(--r-full);
  background: linear-gradient(135deg, var(--jvedio-play-btn) 0%, var(--jvedio-play-btn-hover) 100%);
  border: none; cursor: pointer; display: flex; align-items: center; justify-content: center;
  color: #fff;
  box-shadow: 0 10px 28px rgba(224, 124, 74, .48);
  transition:
    transform var(--dur-base) var(--ease-spring),
    filter var(--dur-fast) var(--ease-standard);
}
.play-fab:hover { transform: scale(1.07); filter: brightness(1.06); }
.play-fab:active { transform: scale(.97); }

/* ---- 缩略图带：图片来源分段 + 就地生成 ---- */
.strip {
  height: 184px; flex-shrink: 0;
  display: flex; flex-direction: column; min-height: 0;
  background: #0d0d0d; border-top: 1px solid #1f1f1f;
}
.strip-head {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3); flex-shrink: 0;
}
.seg {
  display: inline-flex; align-items: center; gap: 2px; padding: 2px;
  background: rgba(255, 255, 255, .06); border-radius: var(--r-md);
}
.seg-item {
  display: inline-flex; align-items: center; gap: 5px;
  height: 24px; padding: 0 10px; border: none; border-radius: var(--r-sm);
  background: transparent; color: #b7b7b7;
  font-size: var(--fs-sm); cursor: pointer; white-space: nowrap;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.seg-item:hover { color: #fff; background: rgba(255, 255, 255, .07); }
.seg-item.active { background: rgba(255, 255, 255, .14); color: #fff; font-weight: var(--fw-semibold); }
.seg-item.is-empty { color: #6b6b6b; }
.seg-count {
  font-size: var(--fs-2xs); color: #8b8b8b;
  font-variant-numeric: tabular-nums;
}
.seg-item.active .seg-count { color: rgba(255, 255, 255, .7); }

.strip-gen-btn {
  margin-left: auto; display: inline-flex; align-items: center; gap: 5px;
  height: 26px; padding: 0 10px; border-radius: var(--r-sm);
  border: 1px solid rgba(255, 255, 255, .12);
  background: transparent; color: #ccc;
  font-size: var(--fs-sm); cursor: pointer; flex-shrink: 0;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.strip-gen-btn:hover:not(:disabled) {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
}
.strip-gen-btn:disabled { opacity: .45; cursor: not-allowed; }

.strip-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.strip-scroll { flex: 1; min-height: 0; }
.thumbs { display: flex; gap: var(--sp-2); padding: 2px var(--sp-3) var(--sp-3); }
.thumb {
  width: 148px; height: 84px; border-radius: var(--r-md); overflow: hidden;
  border: 2px solid transparent; cursor: pointer; flex-shrink: 0; background: #000;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-smooth),
    box-shadow var(--dur-base) var(--ease-smooth);
}
.thumb:hover { transform: translateY(-3px); box-shadow: var(--elev-3); }
.thumb.active { border-color: var(--el-color-primary); }
.thumb img { width: 100%; height: 100%; object-fit: cover; transition: transform var(--dur-slower) var(--ease-smooth); }
.thumb:hover img { transform: scale(1.06); }
.strip-empty {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--sp-2); padding: var(--sp-3); color: #7a7a7a;
  font-size: var(--fs-sm); text-align: center;
}
.strip-hint { font-size: var(--fs-2xs); color: #5f5f5f; }
.gen-prog {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 0 var(--sp-3) var(--sp-2); flex-shrink: 0;
}
.gen-bar { flex: 1; max-width: 320px; }
.gen-msg {
  font-size: var(--fs-2xs); color: #999; max-width: 320px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* ============================================================
   右侧：信息面板
   ============================================================ */
.info-pane {
  display: flex; flex-direction: column; min-width: 0; min-height: 0;
  border-left: 1px solid var(--divider-color);
}
.info-scroll { flex: 1; min-height: 0; height: 100%; }
.info-inner { padding-bottom: var(--sp-8); }

/* ---- ① Hero：一条主阅读线 ---- */
.hero { padding: var(--sp-5) var(--sp-5) var(--sp-4); }
.hero-top { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.hero-vid {
  flex: 1; min-width: 0;
  font-size: var(--fs-3xl); font-weight: var(--fw-extrabold);
  line-height: var(--lh-tight); letter-spacing: var(--ls-tight);
  font-family: 'Times New Roman', var(--font-sans, system-ui), serif;
}
.ghost-btn {
  flex-shrink: 0; width: 26px; height: 26px; border: none; border-radius: var(--r-sm);
  background: transparent; color: var(--window-muted-fg); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  transition: background var(--dur-fast) var(--ease-standard), color var(--dur-fast) var(--ease-standard);
}
.ghost-btn:hover { background: var(--el-fill-color-light, rgba(127, 127, 127, .12)); color: var(--window-fg); }
.fav-btn {
  flex-shrink: 0; width: 32px; height: 32px; border-radius: var(--r-full);
  border: 1px solid var(--divider-color); background: transparent;
  color: var(--window-muted-fg); cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
  transition:
    background var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
}
.fav-btn:hover { color: var(--el-color-warning); border-color: var(--el-color-warning-light-5, #f5dab1); transform: scale(1.06); }
.fav-btn.is-on {
  color: var(--el-color-warning);
  border-color: var(--el-color-warning-light-5, #f5dab1);
  background: var(--el-color-warning-light-9, rgba(230, 162, 60, .12));
}

.hero-title {
  margin: var(--sp-2) 0 0; max-height: calc(var(--fs-md) * var(--lh-snug) * 2);
  font-size: var(--fs-md); font-weight: var(--fw-medium); line-height: var(--lh-snug);
  color: var(--window-sub-fg);
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
}
.hero-stamps { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-3); }
.hero-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-4);
  margin-top: var(--sp-3); font-size: var(--fs-base); color: var(--window-sub-fg);
}
.hero-meta > span { display: inline-flex; align-items: center; gap: 5px; }
.hero-rate {
  display: flex; align-items: center; gap: var(--sp-3); margin-top: var(--sp-3);
}
.hero-rate :deep(.el-rate__icon) { margin-right: 2px; }
.rate-text { font-size: var(--fs-sm); color: var(--window-muted-fg); font-variant-numeric: tabular-nums; }

/* ---- Hero 就地编辑：输入框沿用展示态的字号与字重 ----
   编辑态下「番号」仍是页面上最大的字，字体也继续用展示态那套衬线；
   否则一点编辑整块标题的字号/字体就跳一次，像换了个界面。 */
.hero-vid-edit { flex: 1; min-width: 0; }
.hero-vid-edit :deep(.el-input__wrapper) {
  box-shadow: 0 0 0 1px var(--divider-color) inset;
  padding: 0 var(--sp-2);
}
.hero-vid-edit :deep(.el-input__inner) {
  height: calc(var(--fs-3xl) * var(--lh-tight));
  font-size: var(--fs-3xl); font-weight: var(--fw-extrabold);
  line-height: var(--lh-tight); letter-spacing: var(--ls-tight);
  font-family: 'Times New Roman', var(--font-sans, system-ui), serif;
}
.hero-title-edit { margin-top: var(--sp-2); }
.hero-title-edit :deep(.el-textarea__inner) {
  font-size: var(--fs-md); font-weight: var(--fw-medium); line-height: var(--lh-snug);
  color: var(--window-sub-fg);
}
.hm-field { display: inline-flex; align-items: center; gap: 5px; }
.hm-field em { font-style: normal; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.hm-input { width: 132px; }
.hm-num { width: 96px; }
/* 编辑态：Hero 整体浅底 + 主色描边，一眼看出「现在是可改的」 */
.hero.is-editing {
  border-radius: var(--r-lg);
  background: var(--el-color-primary-light-9);
  box-shadow: 0 0 0 1px var(--el-color-primary-light-7) inset;
}

/* ---- ② 演员 ---- */
.actor-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.actor-chip {
  display: inline-flex; align-items: center; gap: var(--sp-2);
  max-width: 100%; padding: 3px 12px 3px 3px;
  background: var(--sidebar-bg); border: 1px solid var(--divider-color);
  border-radius: var(--r-full); cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
}
.actor-chip:hover {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
  transform: translateY(-1px);
}
.actor-avatar {
  width: 26px; height: 26px; flex-shrink: 0; border-radius: var(--r-full); overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  background: linear-gradient(140deg,
    hsl(var(--h, 210) 62% 58%) 0%,
    hsl(calc(var(--h, 210) + 34) 58% 46%) 100%);
  color: #fff;
  transition: transform var(--dur-base) var(--ease-spring);
}
.actor-chip:hover .actor-avatar { transform: scale(1.08); }
.actor-avatar img { width: 100%; height: 100%; object-fit: cover; }
.monogram { font-size: var(--fs-sm); font-weight: var(--fw-bold); line-height: 1; }
.actor-name { font-size: var(--fs-base); line-height: 1.2; color: var(--window-fg); }

/* ---- ③ 剧情简介 ---- */
.plot-view {
  margin: 0; font-size: var(--fs-base); line-height: var(--lh-relaxed);
  color: var(--window-fg); white-space: pre-wrap; word-break: break-word;
  cursor: text; border-radius: var(--r-sm);
  padding: var(--sp-2); margin: calc(var(--sp-2) * -1);
  transition: background var(--dur-fast) var(--ease-standard);
}
.plot-view:hover { background: var(--el-fill-color-light, rgba(127, 127, 127, .08)); }
.plot-view.is-empty { color: var(--window-muted-fg); font-size: var(--fs-sm); }
.plot-edit :deep(.el-textarea__inner) { font-size: var(--fs-base); line-height: var(--lh-relaxed); }

/* ---- ④ 信息：键值行 + 分类 / 标签 ---- */
.kv-list { display: flex; flex-direction: column; }
.kv {
  display: grid; grid-template-columns: 68px 1fr auto; align-items: center; gap: var(--sp-2);
  padding: 5px 0; border-radius: var(--r-sm);
  font-size: var(--fs-base);
  transition: background var(--dur-fast) var(--ease-standard);
}
.kv.is-link { cursor: pointer; }
.kv.is-link:hover { background: var(--el-fill-color-light, rgba(127, 127, 127, .08)); }
.kv.is-link:hover .kv-v { color: var(--el-color-primary); }
.kv-k { color: var(--window-muted-fg); font-size: var(--fs-sm); text-align: right; }
.kv-v { color: var(--window-fg); min-width: 0; }
/* 编辑态的行：不再是"可点去筛选"的语义，去掉 pointer 与 hover 染色 */
.kv.is-editing { cursor: default; }
.kv.is-editing .kv-k { padding-top: 1px; }
.kv-input { min-width: 0; width: 100%; }
/* 分类 chip 编辑态：带 × 可移除，底色略深以示"可改" */
.chip-genre.is-edit {
  cursor: default;
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-8, rgba(64, 158, 255, .2));
}
/* （.chip-x 的样式沿用下方「我的标签」那一份，不在此处重复定义） */
.genre-add { margin-top: var(--sp-2); max-width: 240px; }

.sub { margin-top: var(--sp-4); }
.sub-title {
  display: flex; align-items: center; gap: var(--sp-2);
  font-size: var(--fs-2xs); color: var(--window-muted-fg);
  font-weight: var(--fw-semibold); letter-spacing: var(--ls-caps);
  text-transform: uppercase; margin-bottom: var(--sp-2);
}
.chips { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.chip {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 3px 10px; border-radius: var(--r-full);
  border: 1px solid var(--divider-color); background: var(--sidebar-bg);
  color: var(--window-sub-fg); font-size: var(--fs-sm); cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    transform var(--dur-base) var(--ease-spring);
}
.chip:hover {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
  color: var(--el-color-primary);
  transform: translateY(-1px);
}
.chip-genre { border-color: transparent; background: var(--chip-primary-bg, rgba(64, 158, 255, .12)); color: var(--chip-primary-fg, var(--el-color-primary)); }
.chip-label { cursor: default; }
.chip-label:hover { transform: none; background: var(--sidebar-bg); border-color: var(--divider-color); color: var(--window-sub-fg); }
.chip.is-current { border-color: var(--el-color-primary); color: var(--el-color-primary); }
.chip-x {
  border: none; background: transparent; padding: 0 0 0 2px; margin: 0;
  color: inherit; opacity: .5; cursor: pointer; font-size: var(--fs-md); line-height: 1;
}
.chip-x:hover { opacity: 1; color: var(--el-color-danger); }

/* ---- ⑤ 文件与工具 ---- */
.path-row { margin-top: var(--sp-3); }
.path-input :deep(.el-input__inner) {
  font-size: var(--fs-sm); color: var(--window-sub-fg);
  font-family: ui-monospace, Consolas, monospace;
}
.file-actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin-top: var(--sp-2); }
.file-actions .el-button { margin-left: 0; }

.mi-toggle {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 0; border: none; background: transparent; cursor: pointer;
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-caps); text-transform: uppercase;
  color: var(--window-muted-fg);
  transition: color var(--dur-fast) var(--ease-standard);
}
.mi-toggle:hover { color: var(--window-fg); }
.mi-arrow { transition: transform var(--dur-base) var(--ease-smooth); transform: rotate(0deg); }
.mi-arrow.is-open { transform: rotate(90deg); }
.mi-body { margin-top: var(--sp-2); }
.mi-loading { display: flex; align-items: center; gap: var(--sp-2); color: var(--window-muted-fg); font-size: var(--fs-sm); }
.is-spinning { animation: ds-spin .9s linear infinite; }

/* ---- 通用 ---- */
.muted { margin: 0; color: var(--window-muted-fg); font-size: var(--fs-base); }
.text-ellipsis { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; }
.link-btn {
  border: none; background: none; padding: 0; margin: 0;
  font-size: var(--fs-2xs); letter-spacing: var(--ls-wide);
  color: var(--el-color-primary); cursor: pointer; font-family: inherit;
}
.link-btn:hover { text-decoration: underline; }

/* 标签管理对话框 */
.label-editor { display: flex; flex-direction: column; gap: var(--sp-4); }
.label-block { display: flex; flex-direction: column; gap: var(--sp-2); }
.label-block-title {
  font-size: var(--fs-sm); font-weight: var(--fw-semibold);
  color: var(--window-muted-fg); letter-spacing: var(--ls-wide);
}
.label-pick {
  cursor: pointer; user-select: none;
  transition: filter var(--dur-fast) var(--ease-standard), transform var(--dur-base) var(--ease-spring);
}
.label-pick:hover { filter: brightness(1.08); transform: translateY(-1px); }

/* 响应式：仅在「确存放不下两栏」时才落为上下布局（详情窗口 minWidth=760），
   且上下布局要给出明确的高度配比 —— 舞台 44%、信息 56%，
   否则 auto 行会把舞台压成一条缝。 */
@media (max-width: 800px) {
  .details-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(220px, 44%) minmax(0, 1fr);
  }
  .info-pane { border-left: none; border-top: 1px solid var(--divider-color); }
  .strip { height: 156px; }            /* 窄窗口下缩略图带收一点，把高度让给舞台 */
  .thumb { width: 128px; height: 74px; }
}
/* 矮窗口：缩略图带再收一档，保证大图区至少还有可用高度 */
@media (max-height: 640px) {
  .strip { height: 150px; }
  .thumb { width: 124px; height: 72px; }
}
</style>
