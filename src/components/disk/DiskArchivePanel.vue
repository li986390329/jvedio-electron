<!--
  磁盘归档：把散落各处的影片按「系列 / 女优 / 类型」实体归类到统一目录。
  【交互范式】主从双栏实体目录：左栏是「实体清单」（苍井空 25 部 / XX系列 12 部…），
  用户根本不需要知道影片现在散落在哪个路径 —— 点一个实体就归它，程序自动定位全部文件。
  右栏是所选实体的影片明细（源路径仅作参考信息展示）。
  四态流转：清单（实体选片）→ 计划（只读预览）→ 执行（任务面板可查/可取消）→ 结果。
-->
<template>
  <div class="archive-panel ds-view-root">
    <div class="panel-head">
      <div class="head-left">
        <template v-if="mode === 'list'">
          <span class="head-stat" :title="store.targetDir">
            目标目录：{{ store.targetDir || '未设置（先在右侧选择）' }}
          </span>
          <span class="head-stat ds-num">共 {{ store.films.length }} 部 · {{ entities.length }} 组</span>
          <span class="head-stat ds-num" v-if="archivedCount" title="最近一次归档完成的影片（ArchiveDate 非空）">
            已归档 {{ archivedCount }} 部
          </span>
          <el-select
            v-if="mode === 'list'"
            v-model="archiveFilter" size="small" class="head-filter"
            aria-label="归档状态筛选">
            <el-option label="全部影片" value="all" />
            <el-option label="未归档" value="unarchived" />
            <el-option label="已归档" value="archived" />
          </el-select>
        </template>
        <template v-else-if="mode === 'plan' && store.plan">
          <span class="head-stat ds-num">
            计划：{{ planSummary.ok }} 部可归档<template v-if="planSummary.conflict"> · {{ planSummary.conflict }} 部有重名</template><template v-if="planSummary.warn"> · {{ planSummary.warn }} 部有警告</template><template v-if="planSummary.error"> · {{ planSummary.error }} 部不可归档</template>
          </span>
          <span class="head-stat ds-num">{{ planSummary.fileCount }} 个文件 · {{ formatBytes(planSummary.totalBytes) }}</span>
        </template>
        <template v-else-if="mode === 'running'">
          <span class="head-stat">{{ store.progress?.message || '正在执行归档…' }}</span>
        </template>
        <template v-else-if="mode === 'done' && store.lastResult">
          <span class="head-stat ds-num">
            归档完成：成功 {{ store.lastResult.moved }} 部<template v-if="store.lastResult.failed.length"> · 失败 {{ store.lastResult.failed.length }} 部</template>
            · {{ store.lastResult.fileCount }} 个文件 · 耗时 {{ (store.lastResult.durationMs / 1000).toFixed(1) }}s
          </span>
          <span v-if="store.lastResult.migratedPlayback" class="head-stat ds-num">迁移播放记录 {{ store.lastResult.migratedPlayback }} 条</span>
          <span v-if="store.lastResult.cleanedDirs" class="head-stat ds-num">清理空目录 {{ store.lastResult.cleanedDirs }} 个</span>
        </template>
      </div>
      <div class="head-right">
        <el-input
          v-if="mode === 'list'"
          v-model="keyword" size="small" clearable placeholder="番号 / 标题 / 路径"
          class="head-search" />
        <el-button
          v-if="mode === 'list'"
          size="small" :icon="FolderOpened" @click="pickTarget">
          {{ store.targetDir ? '更换目标目录' : '选择目标目录' }}
        </el-button>
        <el-button
          v-if="mode === 'list'"
          size="small" text :icon="Setting" @click="showOptions = !showOptions">
          归档设置
        </el-button>
        <el-button size="small" :icon="Refresh" :loading="store.loading" @click="refreshList">
          刷新清单
        </el-button>
      </div>
    </div>

    <!-- 归档设置：方案预设（目标结构）+ 结构/文件名模板 + 实时示例 -->
    <div v-if="showOptions && mode === 'list'" class="options-bar">
      <div class="opt-row">
        <span class="opt-label">归档方案</span>
        <div class="preset-chips">
          <button
            v-for="p in ARCHIVE_PRESETS" :key="p.key"
            type="button" class="preset-chip"
            :class="{ active: activePreset === p.key }"
            :title="p.desc"
            @click="store.patchOptions({ dirTemplate: p.template })">
            {{ p.label }}
          </button>
          <span v-if="activePreset === 'custom'" class="preset-note">自定义</span>
        </div>
        <el-input v-model="optTemplate" size="small" class="opt-template" placeholder="{Actor}/{VID}">
          <template #prepend>结构</template>
        </el-input>
        <el-input v-model="optNameTemplate" size="small" class="opt-template" placeholder="{VID}">
          <template #prepend>文件名</template>
        </el-input>
      </div>
      <div class="opt-row">
        <span class="opt-label">随迁</span>
        <el-checkbox v-model="optSubtitles" size="small">字幕</el-checkbox>
        <el-checkbox v-model="optNfo" size="small">NFO</el-checkbox>
        <el-checkbox v-model="optImageDirs" size="small">随片图片目录</el-checkbox>
        <el-checkbox v-model="optMigrate" size="small">播放进度</el-checkbox>
        <el-checkbox v-model="optCleanDirs" size="small">清理源空目录</el-checkbox>
        <span class="opt-hint">变量段无值时（如未刮削无女优）归入「未分类」</span>
      </div>
      <div v-if="examplePath" class="opt-row example-row">
        <span class="opt-label">示例</span>
        <span class="example-path ds-num" :title="examplePath">{{ examplePath }}</span>
      </div>
    </div>

    <!-- 执行中 -->
    <div v-if="mode === 'running'" class="running-block">
      <el-progress
        :percentage="store.progress?.progress ?? 0"
        :stroke-width="10"
        :status="store.progress?.failed ? 'warning' : undefined" />
      <p class="running-msg">
        {{ store.progress?.message || '正在执行归档…' }}
        <span class="ds-num" v-if="store.progress?.current">（{{ store.progress.current }}/{{ store.progress.total }}）</span>
        —— 可在「任务面板」查看详情或取消；已完成的影片保留，未开始的不会动。
      </p>
    </div>

    <!-- 完成 -->
    <div v-else-if="mode === 'done' && store.lastResult" class="done-block">
      <div class="result-cards">
        <div class="result-card ok">
          <span class="rc-label">成功归档</span>
          <strong class="ds-num">{{ store.lastResult.moved }} 部</strong>
        </div>
        <div class="result-card" :class="{ bad: store.lastResult.failed.length }">
          <span class="rc-label">失败</span>
          <strong class="ds-num">{{ store.lastResult.failed.length }} 部</strong>
        </div>
        <div class="result-card">
          <span class="rc-label">移动文件</span>
          <strong class="ds-num">{{ store.lastResult.fileCount }}</strong>
        </div>
        <div class="result-card">
          <span class="rc-label">播放记录迁移</span>
          <strong class="ds-num">{{ store.lastResult.migratedPlayback }}</strong>
        </div>
      </div>
      <ul v-if="store.lastResult.failed.length" class="failed-list">
        <li v-for="f in store.lastResult.failed" :key="f.dataId" :title="f.error">
          <span class="ds-num">{{ f.vid || f.dataId }}</span>
          <span class="failed-why">{{ f.error }}</span>
        </li>
      </ul>
      <div class="done-actions">
        <el-button size="small" type="primary" :icon="ArrowLeft" @click="backToList">返回清单</el-button>
        <span class="done-hint">库内路径已同步更新，播放进度{{ store.lastResult.migratedPlayback ? '已迁移' : '未开启迁移' }}。</span>
      </div>
    </div>

    <StateBlock
      v-else
      :loading="mode === 'list' ? store.loading : store.planning"
      :error="mode === 'list' ? store.error : store.planError"
      :has-data="mode === 'list' ? entities.length > 0 : planRows.length > 0"
      :blocking="false"
      fill
      :loading-text="mode === 'list' ? '正在获取影片清单…' : '正在探测归档计划…'"
      empty-text="当前库没有可归档的影片">
      <template #empty-icon><el-icon :size="36"><Box /></el-icon></template>
      <template #empty-action>
        <el-button size="small" type="primary" @click="refreshList">刷新清单</el-button>
      </template>
      <template #skeleton>
        <div class="skeleton-list">
          <div v-for="n in 8" :key="n" class="skeleton-row ds-skeleton"></div>
        </div>
      </template>

      <!-- ============ 清单：主从双栏实体目录 ============ -->
      <div v-if="mode === 'list'" class="catalog-split">
        <!-- 左：实体目录（系列/女优/类型/年份/首字母），勾选 = 批量归档 -->
        <div class="catalog-left">
          <div class="dim-tabs">
            <button
              v-for="d in DIMENSIONS" :key="d.key"
              type="button" class="dim-tab"
              :class="{ active: store.groupBy === d.key }"
              :title="d.desc"
              @click="switchGroupBy(d.key)">
              {{ d.label }}
            </button>
          </div>
          <div class="cat-colhead entity-colhead">
            <el-checkbox
              :model-value="allEntitiesChecked" :indeterminate="someEntitiesChecked"
              size="small" @change="onSelectAllEntities" />
            <span>名称</span><span class="col-count">部数</span><span class="col-size">大小</span>
          </div>
          <div class="cat-viewport" ref="entityViewport" @scroll.passive="entityV.onScroll">
            <div class="list-virtual" :style="{ height: entityTotal + 'px' }">
              <div class="list-window" :style="{ transform: `translateY(${entityOffsetY}px)` }">
                <div
                  v-for="e in visibleEntities" :key="e.key"
                  class="entity-row"
                  :class="{ active: activeEntity?.key === e.key }"
                  @click="onEntityRowClick(e.key)">
                  <el-checkbox
                    :model-value="entitySel.has(e.key)"
                    size="small" @click.stop
                    @change="(v: unknown) => toggleEntity(e.key, !!v)" />
                  <div class="entity-name" :title="e.label">{{ e.label }}</div>
                  <span class="entity-count ds-num">{{ e.count }} 部</span>
                  <span class="entity-size ds-num">{{ formatBytes(e.bytes) }}</span>
                </div>
              </div>
            </div>
          </div>
          <transition name="selbar">
            <div v-if="entitySel.size" class="selection-bar">
              <span class="sel-count">已选 <strong class="ds-num">{{ selectedEntityFilms.length }}</strong> 部影片（{{ entitySel.size }} 个分组）</span>
              <el-button type="primary" size="small" @click="archiveEntities">
                归档选中组
              </el-button>
            </div>
          </transition>
        </div>

        <!-- 右：当前实体的影片明细（源路径仅作参考） -->
        <div class="catalog-right">
          <div class="cat-head">
            <span class="cat-title" :title="activeEntity?.label">{{ activeEntity?.label || '左侧选择一个分组' }}</span>
            <span class="ds-num cat-head-stat" v-if="activeEntity">
              {{ activeEntityFilms.length }} 部 · {{ formatBytes(activeEntityBytes) }}
            </span>
            <!-- 归档入口统一在下方选中条：选中类别后右栏默认全选，这里的按钮与之重复，已移除 -->
          </div>
          <div class="cat-colhead film-colhead">
            <el-checkbox
              :model-value="allFilmsChecked" :indeterminate="someFilmsChecked"
              size="small" @change="onSelectAllFilms" />
            <span>番号</span><span>影片 / 女优 / 日期</span><span class="col-size">大小</span><span class="col-path">所在位置</span>
          </div>
          <div class="cat-viewport" ref="filmViewport" @scroll.passive="filmV.onScroll">
            <div class="list-virtual" :style="{ height: filmTotal + 'px' }">
              <div class="list-window" :style="{ transform: `translateY(${filmOffsetY}px)` }">
                <div
                  v-for="f in visibleFilms" :key="f.dataId"
                  class="film-row"
                  :class="{ 'is-selected': filmSel.has(f.dataId) }"
                  @click="toggleFilm(f.dataId, !filmSel.has(f.dataId))">
                  <el-checkbox
                    :model-value="filmSel.has(f.dataId)"
                    size="small" @click.stop
                    @change="(v: unknown) => toggleFilm(f.dataId, !!v)" />
                  <!-- 番号独立成列且固定宽度：此前藏在次行小字里被长标题挤掉，用户根本看不到 -->
                  <span class="row-vid ds-num" :title="f.vid || '无番号'">{{ f.vid || '无番号' }}</span>
                  <div class="title-cell">
                    <div class="title-line">
                      <span v-if="f.archivedAt" class="archived-tag" :title="`已归档：${f.archivedAt}（再次归档属于换方案重组）`">已归档</span>
                      <span class="row-title" :title="f.title || f.path">{{ f.title || f.path }}</span>
                      <span v-if="f.isSubSection" class="seg-tag" title="分段影片：所有分段文件会一起归档">分段</span>
                    </div>
                    <div class="row-sub">
                      <span v-if="f.actor" :title="`女优：${f.actor}`">{{ f.actor }}</span>
                      <span v-if="f.actor && f.releaseDate" class="sub-sep" aria-hidden="true">|</span>
                      <span v-if="f.releaseDate" class="ds-num" :title="`发行日期：${f.releaseDate}`">{{ f.releaseDate }}</span>
                      <span v-if="f.series" class="sub-sep" aria-hidden="true">|</span>
                      <span v-if="f.series" :title="`系列：${f.series}`">{{ f.series }}</span>
                    </div>
                  </div>
                  <div class="size-cell">
                    <strong class="ds-num">{{ formatBytes(f.size) }}</strong>
                  </div>
                  <div class="path-cell" :title="f.path">{{ f.path }}</div>
                </div>
              </div>
            </div>
          </div>
          <transition name="selbar">
            <div v-if="filmSel.size" class="selection-bar">
              <span class="sel-count">已选 <strong class="ds-num">{{ filmSel.size }}</strong> 部影片，共 <span class="ds-num">{{ formatBytes(selectedFilmsBytes) }}</span></span>
            <el-button type="primary" size="small" @click="archiveFilmSelection">
              归档选中影片
            </el-button>
            </div>
          </transition>
        </div>
      </div>

      <!-- ============ 计划预览 ============ -->
      <div v-else-if="mode === 'plan' && store.plan" class="list-wrap plan-wrap">
        <el-alert
          v-if="store.lastError"
          :title="store.lastError"
          type="warning"
          :closable="false"
          class="plan-error" />
        <div class="list-colhead plan-colhead">
          <span class="col-status">状态</span>
          <span class="col-vid">番号</span>
          <span class="col-film">影片 / 当前位置</span>
          <span class="col-size">大小</span>
          <span class="col-move" title="目标目录中的相对位置；跨盘/只读会额外标注">归档位置</span>
          <span class="col-files">文件</span>
          <span class="col-note">备注</span>
        </div>
        <div class="cat-viewport" ref="planViewport" @scroll.passive="planV.onScroll">
          <div class="list-virtual" :style="{ height: planTotal + 'px' }">
            <div class="list-window" :style="{ transform: `translateY(${planOffsetY}px)` }">
              <div
                v-for="row in visiblePlanRows" :key="row.dataId"
                class="film-row plan-row"
                :class="{ 'is-error': row.status === 'error', 'is-conflict': row.status === 'conflict', 'is-warn': row.status === 'warn' }">
                <span class="status-badge" :title="statusText(row.status)">{{ statusText(row.status) }}</span>
                <!-- 番号独立成列：与清单页同一套 .row-vid，避免和长标题挤在一格里看不清 -->
                <span class="row-vid ds-num" :title="row.vid || row.originalName">{{ row.vid || row.originalName }}</span>
                <div class="title-cell">
                  <div class="title-line">
                    <span class="row-title" :title="row.title || row.originalName">{{ row.title || row.originalName }}</span>
                  </div>
                  <div class="row-sub"><span :title="row.sourceDir">{{ row.sourceDir }}</span></div>
                </div>
                <div class="size-cell"><strong class="ds-num">{{ formatBytes(row.size) }}</strong></div>
                <div class="move-cell" :title="`${row.sourceDir} → ${row.targetFilmDir}`">
                  <span class="move-name">{{ relDirOf(row) }}</span>
                  <span v-if="row.crossDrive" class="move-flag" title="跨盘移动（复制+删除，较慢）">跨盘</span>
                  <span v-if="row.readOnlyCount" class="move-flag ro" title="只读文件将在执行前放开写权限">只读×{{ row.readOnlyCount }}</span>
                </div>
                <div class="files-cell ds-num">{{ row.files.length }}</div>
                <div class="note-cell" :title="notesOf(row)">{{ notesOf(row) || '—' }}</div>
              </div>
            </div>
          </div>
        </div>
        <transition name="selbar">
          <div class="selection-bar">
            <span class="sel-count">
              {{ planSummary.ok + planSummary.conflict + planSummary.warn }} 部待归档 ·
              {{ planSummary.fileCount }} 个文件 · {{ formatBytes(planSummary.totalBytes) }}
            </span>
            <el-button size="small" :icon="ArrowLeft" @click="backToList">返回清单</el-button>
            <el-button
              type="primary" size="small"
              :disabled="planSummary.ok + planSummary.conflict + planSummary.warn === 0 || store.executing"
              @click="confirmExecute">
              执行归档
            </el-button>
          </div>
        </transition>
      </div>
    </StateBlock>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { ArrowLeft, Box, FolderOpened, Refresh, Setting } from '@element-plus/icons-vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import StateBlock from '@/components/common/StateBlock.vue';
import { useDiskArchiveStore } from '@/stores/disk-archive.store';
import { formatBytes } from '@/utils/format';
import type { ArchiveFilmRow, ArchivePlanItem } from '@/types';

const props = defineProps<{ dbId: number }>();

const store = useDiskArchiveStore();
const showOptions = ref(false);
const keyword = ref('');
/** 归档状态筛选：all=全部 / unarchived=从未归档 / archived=归档过（ArchiveDate 非空） */
const archiveFilter = ref<'all' | 'unarchived' | 'archived'>('all');
/** 全库已归档影片数（不受筛选影响，给顶部统计用） */
const archivedCount = computed(() => store.films.filter(f => !!f.archivedAt).length);

/* ---------- 四态视图 ---------- */
const mode = computed<'list' | 'plan' | 'running' | 'done'>(() => {
  if (store.lastResult) return 'done';
  if (store.executing || (store.progress && store.progress.progress > 0 && store.progress.progress < 100)) return 'running';
  if (store.plan) return 'plan';
  return 'list';
});
const planSummary = computed(() => store.plan?.summary || {
  total: 0, ok: 0, conflict: 0, warn: 0, error: 0, fileCount: 0, totalBytes: 0,
});

/* ---------- 归档设置（方案预设 / 模板 / 随迁） ---------- */
/** 与主进程 plan-core.ARCHIVE_PRESETS 同源（渲染层不可 import 主进程模块，此处镜像） */
const ARCHIVE_PRESETS = [
  { key: 'actor',  label: '按女优',   desc: '主女优（第一位）分文件夹：女优/番号/', template: '{Actor}/{VID}' },
  { key: 'series', label: '按系列',   desc: '系列分文件夹：系列/番号/', template: '{Series}/{VID}' },
  { key: 'genre',  label: '按类型',   desc: '首个类型分文件夹：类型/番号/', template: '{Genre}/{VID}' },
  { key: 'year',   label: '按年份',   desc: '发行年份分文件夹：年份/番号/', template: '{Year}/{VID}' },
  { key: 'letter', label: '按首字母', desc: '番号首字母分文件夹（数字归 #）：A/番号/', template: '{FirstLetter}/{VID}' },
  { key: 'film',   label: '每片一夹', desc: '不分大类，每部影片一个番号文件夹：番号/', template: '{VID}' },
  { key: 'flat',   label: '全部平铺', desc: '不建子文件夹，全部堆在目标根目录（靠番号文件名区分）', template: '' },
] as const;

const activePreset = computed(() =>
  ARCHIVE_PRESETS.find(p => p.template === (store.options.dirTemplate ?? ''))?.key || 'custom');

const optTemplate = computed({
  get: () => store.options.dirTemplate ?? '',
  set: (v: string) => store.patchOptions({ dirTemplate: v }),
});
const optNameTemplate = computed({
  get: () => store.options.nameTemplate || '{VID}',
  set: (v: string) => store.patchOptions({ nameTemplate: v }),
});
const optSubtitles = computed({
  get: () => store.options.includeSubtitles,
  set: (v: unknown) => store.patchOptions({ includeSubtitles: !!v }),
});
const optNfo = computed({
  get: () => store.options.includeNfo,
  set: (v: unknown) => store.patchOptions({ includeNfo: !!v }),
});
const optImageDirs = computed({
  get: () => store.options.includeImageDirs,
  set: (v: unknown) => store.patchOptions({ includeImageDirs: !!v }),
});
const optMigrate = computed({
  get: () => store.options.migratePlayback,
  set: (v: unknown) => store.patchOptions({ migratePlayback: !!v }),
});
const optCleanDirs = computed({
  get: () => store.options.cleanEmptySourceDirs,
  set: (v: unknown) => store.patchOptions({ cleanEmptySourceDirs: !!v }),
});

function fileNameOf(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i >= 0 ? p.slice(i + 1) : p;
}

/** 实时示例：与 plan-core.renderArchiveDir 同规则的轻量渲染 */
function previewRender(tpl: string, f: ArchiveFilmRow): string {
  const vid = f.vid || '';
  const first = vid.trim().charAt(0).toUpperCase();
  const firstLetter = /[0-9]/.test(first) ? '#' : (first || '#');
  const vars: Record<string, string> = {
    VID: vid, Title: f.title || '', Actor: f.actor || '', Series: f.series || '',
    Genre: f.genre || '', Year: f.releaseDate?.slice(0, 4) || '', ReleaseDate: f.releaseDate || '',
    FirstLetter: firstLetter,
  };
  return String(tpl || '').trim().split('/')
    .map(seg => {
      let s = seg.replace(/\{FirstLetter\}/g, firstLetter)
        .replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
      s = s.replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim();
      return s || '未分类';
    })
    .filter(Boolean)
    .join('\\');
}
const examplePath = computed(() => {
  const f = store.films[0];
  if (!f || !store.targetDir) return '';
  const base = (f.vid || fileNameOf(f.path).replace(/\.[^.]+$/, '')).replace(/[\\/:*?"<>|]/g, '_');
  const rel = previewRender(store.options.dirTemplate || '', f);
  const dir = rel ? `${store.targetDir}\\${rel}` : store.targetDir;
  return `${dir}\\${base}\\${base}.mp4`;
});

/* ---------- 实体目录（左栏）：按女优/系列/类型/年份/首字母组织 ---------- */
const DIMENSIONS = [
  { key: 'actor',  label: '女优',   desc: '按女优分组：多女优影片会同时出现在每位女优组里' },
  { key: 'series', label: '系列',   desc: '按系列分组：点一个系列，把该系列全部影片归到一起' },
  { key: 'genre',  label: '类型',   desc: '按全部类型分组：多类型影片同时出现在每个类型组（与侧栏类型计数同口径）' },
  { key: 'year',   label: '年份',   desc: '按发行年份分组' },
  { key: 'letter', label: '首字母', desc: '按番号首字母分组（数字归 #）' },
] as const;
const dimensionLabel = computed(() =>
  DIMENSIONS.find(d => d.key === store.groupBy)?.label || '分组');

/** 一部影片可属于多个实体（多女优 / 多类型）；归档模板仍只用首位，互不冲突 */
function entityKeysOf(f: ArchiveFilmRow, dim: string): string[] {
  switch (dim) {
    case 'actor': return f.actors?.length ? f.actors : ['未刮削'];
    case 'series': return [f.series || '未分类'];
    case 'genre': return f.genres?.length ? f.genres : ['未分类'];
    case 'year': return [(f.releaseDate || '').slice(0, 4) || '未知年份'];
    default: {
      const first = (f.vid || '').trim().charAt(0).toUpperCase();
      return [first ? (/[0-9]/.test(first) ? '#' : first) : '未识别'];
    }
  }
}

interface EntityRow {
  key: string; label: string; count: number; bytes: number; films: ArchiveFilmRow[];
}

const filteredFilms = computed(() => {
  const kw = keyword.value.trim().toLowerCase();
  const af = archiveFilter.value;
  return store.films.filter(f => {
    if (af === 'archived' && !f.archivedAt) return false;
    if (af === 'unarchived' && f.archivedAt) return false;
    return !kw || `${f.title} ${f.vid} ${f.path}`.toLowerCase().includes(kw);
  });
});

/** 实体清单：首位固定「全部影片」，其余按当前维度分组（大组在前） */
const entities = computed<EntityRow[]>(() => {
  const dim = store.groupBy;
  const groups = new Map<string, ArchiveFilmRow[]>();
  for (const f of filteredFilms.value) {
    // 多值维度：同一部影片进多个组（类型/女优），每组各自完整展示该实体全部影片
    for (const key of entityKeysOf(f, dim)) {
      const list = groups.get(key) || [];
      list.push(f);
      groups.set(key, list);
    }
  }
  const out: EntityRow[] = [];
  for (const [key, list] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    out.push({
      key: `dim:${key}`, label: key, count: list.length,
      bytes: list.reduce((s, f) => s + f.size, 0), films: list,
    });
  }
  if (filteredFilms.value.length) {
    out.unshift({
      key: '__all__', label: '全部影片', count: filteredFilms.value.length,
      bytes: filteredFilms.value.reduce((s, f) => s + f.size, 0),
      films: filteredFilms.value,
    });
  }
  return out;
});

const selectedEntityFilms = computed(() => {
  // 多值分组下同一部影片可能同时属于多个被选中的组；提交计划前按 DataID 去重，
  // 否则 planArchive 会把同一部影片搬两次（第二次目标已存在 → _1 副本）。
  const byId = new Map<number, ArchiveFilmRow>();
  for (const e of entities.value) {
    if (!entitySel.value.has(e.key)) continue;
    for (const f of e.films) if (!byId.has(f.dataId)) byId.set(f.dataId, f);
  }
  return [...byId.values()];
});

/* 右栏：当前实体的影片 */
const activeEntity = computed(() =>
  entities.value.find(e => e.key === activeEntityKey.value)
  ?? (entities.value.length > 1 ? entities.value[1] : entities.value[0])
  ?? null);
const activeEntityFilms = computed(() => activeEntity.value?.films || []);
const activeEntityBytes = computed(() => activeEntity.value?.bytes || 0);

const entitySel = ref<Set<string>>(new Set());
const filmSel = ref<Set<number>>(new Set());
const activeEntityKey = ref('');

/** 右栏默认全选当前实体影片：选中左侧类别即可直接「归档选中影片」，个别不需要的再手动取消 */
function selectAllActiveFilms(): void {
  filmSel.value = new Set(activeEntityFilms.value.map(f => f.dataId));
}
function selectEntity(key: string): void {
  activeEntityKey.value = key;
  selectAllActiveFilms();
  // 切换实体后右栏从第一条看起。旧 scrollTop 若大于新实体列表高度，
  // 虚拟窗口会算出空范围（filmStart > filmEnd），表现为「右侧没切换/空白」。
  filmV.reset();
}
function toggleEntity(key: string, checked: boolean): void {
  const next = new Set(entitySel.value);
  if (checked) next.add(key); else next.delete(key);
  entitySel.value = next;
  // 复选框原本只改批量勾选、@click.stop 又挡住了整行的 selectEntity：
  // 用户点了勾选框后右侧不跟着切，必须再点一次名字。勾选即视为选中该组。
  if (checked) selectEntity(key);
}
/** 整行点击 = 勾选/取消该组（此前仅切换右栏显示，必须精准点到复选框才算选中）。
 *  复选框的 @click.stop 保证点框时只走 change，不会在这里重复 toggle。 */
function onEntityRowClick(key: string): void {
  toggleEntity(key, !entitySel.value.has(key));
}
/** 切换选片维度：清单整体重建，旧的滚动位置/勾选状态全部作废 */
function switchGroupBy(key: (typeof DIMENSIONS)[number]['key']): void {
  if (store.groupBy === key) return;
  store.setGroupBy(key);
  activeEntityKey.value = '__all__';
  entitySel.value = new Set();
  selectAllActiveFilms();
  entityV.reset();
  filmV.reset();
}
function toggleFilm(dataId: number, checked: boolean): void {
  const next = new Set(filmSel.value);
  if (checked) next.add(dataId); else next.delete(dataId);
  filmSel.value = next;
}
const allEntitiesChecked = computed(() =>
  entities.value.length > 0 && entities.value.every(e => entitySel.value.has(e.key)));
const someEntitiesChecked = computed(() => entities.value.some(e => entitySel.value.has(e.key)));
function onSelectAllEntities(v: unknown): void {
  const checked = !!v;
  const next = new Set(entitySel.value);
  for (const e of entities.value) { if (checked) next.add(e.key); else next.delete(e.key); }
  entitySel.value = next;
}
const allFilmsChecked = computed(() =>
  activeEntityFilms.value.length > 0 && activeEntityFilms.value.every(f => filmSel.value.has(f.dataId)));
const someFilmsChecked = computed(() => activeEntityFilms.value.some(f => filmSel.value.has(f.dataId)));
function onSelectAllFilms(v: unknown): void {
  const checked = !!v;
  const next = new Set(filmSel.value);
  for (const f of activeEntityFilms.value) { if (checked) next.add(f.dataId); else next.delete(f.dataId); }
  filmSel.value = next;
}
const selectedFilmsBytes = computed(() =>
  activeEntityFilms.value.filter(f => filmSel.value.has(f.dataId)).reduce((s, f) => s + f.size, 0));

/* ---------- 虚拟滚动（三处视口共用一套逻辑） ---------- */
const ENTITY_ROW_H = 40;
const FILM_ROW_H = 52;
const PLAN_ROW_H = 56;
const BUFFER = 6;

// viewport 由模板字符串 ref 注入（见模板 ref="entityViewport" / filmViewport / planViewport）。
// 【必须同名】此前 makeVScroll 内部自建 ref，模板却绑定另一个名字 → scrollTop 永远 0，
// 虚拟列表只渲染首屏约 10 行，滚动到底也没有后续内容（"列表展示不全"的直接原因）。
function makeVScroll(viewport: Ref<HTMLElement | null>) {
  const scrollTop = ref(0);
  const viewH = ref(480);
  let raf = 0;
  const onScroll = (): void => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const el = viewport.value;
      if (el) scrollTop.value = el.scrollTop;
    });
  };
  let obs: ResizeObserver | null = null;
  watch(viewport, (el) => {
    obs?.disconnect(); obs = null;
    if (!el) return;
    viewH.value = el.clientHeight || viewH.value;
    // 视图切回（v-if 重建 DOM）时把保留的计算偏移写回 DOM：
    // 否则 DOM scrollTop=0，下一次 onScroll 会用 0 覆盖计算值 → 跳回顶部。
    if (el.scrollTop !== scrollTop.value) el.scrollTop = scrollTop.value;
    obs = new ResizeObserver(() => { if (el.clientHeight) viewH.value = el.clientHeight; });
    obs.observe(el);
  });
  onBeforeUnmount(() => { obs?.disconnect(); obs = null; });
  /**
   * 滚动位置必须同时写两处：scrollTop 是虚拟窗口的计算值，viewport.scrollTop 是 DOM 真实位置。
   * 只改前者的话，下一次用户滚动时 onScroll 会把 DOM 旧位置读回来，出现「跳回」。
   */
  const reset = (): void => { scrollTop.value = 0; const el = viewport.value; if (el) el.scrollTop = 0; };
  /** 恢复到指定偏移：DOM 可能刚重建、还可能没布局完，用 rAF 再写一次确保生效 */
  const restore = (top: number): void => {
    scrollTop.value = Math.max(0, top);
    const apply = () => { const el = viewport.value; if (el && el.scrollTop !== scrollTop.value) el.scrollTop = scrollTop.value; };
    apply();
    requestAnimationFrame(apply);
  };
  return { viewport, scrollTop, viewH, onScroll, reset, restore };
}

/** 三个滚动容器：与模板字符串 ref 严格同名，Vue 会在挂载时写入 DOM 元素 */
const entityViewport = ref<HTMLElement | null>(null);
const filmViewport = ref<HTMLElement | null>(null);
const planViewport = ref<HTMLElement | null>(null);
const entityV = makeVScroll(entityViewport);
const filmV = makeVScroll(filmViewport);
const planV = makeVScroll(planViewport);

/**
 * 虚拟窗口边界：视图切换（plan ↔ list）期间 DOM 会销毁重建，scrollTop 若残留旧值，
 * 可能远超新列表总高度 → start > end → slice 返回空 → 左栏「滚动条高度正确但没内容」。
 * 夹紧到合法范围并保证至少渲染一行，作为 UI reset 之外的最后防线。
 */
function windowRange(scrollTop: number, viewH: number, rowH: number, count: number): [number, number] {
  if (!count) return [0, 0];
  const start = Math.min(Math.max(0, Math.floor(scrollTop / rowH) - BUFFER), count - 1);
  const end = Math.max(Math.min(count, Math.ceil((scrollTop + viewH) / rowH) + BUFFER), start + 1);
  return [start, end];
}

// 搜索词/归档筛选变化才回顶（清单整体 reload 不在此复位：归档返回时要恢复用户原来的滚动位置）
watch([keyword, archiveFilter], () => { entityV.reset(); filmV.reset(); });

const entityWindow = computed(() => windowRange(entityV.scrollTop.value, entityV.viewH.value, ENTITY_ROW_H, entities.value.length));
const entityTotal = computed(() => entities.value.length * ENTITY_ROW_H);
const entityStart = computed(() => entityWindow.value[0]);
const entityEnd = computed(() => entityWindow.value[1]);
const entityOffsetY = computed(() => entityStart.value * ENTITY_ROW_H);
const visibleEntities = computed(() => entities.value.slice(entityStart.value, entityEnd.value));

const filmWindow = computed(() => windowRange(filmV.scrollTop.value, filmV.viewH.value, FILM_ROW_H, activeEntityFilms.value.length));
const filmTotal = computed(() => activeEntityFilms.value.length * FILM_ROW_H);
const filmStart = computed(() => filmWindow.value[0]);
const filmEnd = computed(() => filmWindow.value[1]);
const filmOffsetY = computed(() => filmStart.value * FILM_ROW_H);
const visibleFilms = computed(() => activeEntityFilms.value.slice(filmStart.value, filmEnd.value));

const planRows = computed<ArchivePlanItem[]>(() => store.plan?.items || []);
const planWindow = computed(() => windowRange(planV.scrollTop.value, planV.viewH.value, PLAN_ROW_H, planRows.value.length));
const planTotal = computed(() => planRows.value.length * PLAN_ROW_H);
const planStart = computed(() => planWindow.value[0]);
const planEnd = computed(() => planWindow.value[1]);
const planOffsetY = computed(() => planStart.value * PLAN_ROW_H);
const visiblePlanRows = computed(() => planRows.value.slice(planStart.value, planEnd.value));

/* ---------- 计划 / 执行 ---------- */
function statusText(s: ArchivePlanItem['status']): string {
  if (s === 'ok') return '可归档';
  if (s === 'conflict') return '有重名';
  if (s === 'warn') return '有警告';
  return '不可归档';
}
function notesOf(row: ArchivePlanItem): string {
  const parts: string[] = [];
  if (row.conflicts.length) parts.push(`重名 ${row.conflicts.length} 个（执行时自动加 _1 后缀）`);
  parts.push(...row.warnings);
  return parts.join('；');
}
function relDirOf(row: ArchivePlanItem): string {
  const t = store.plan?.targetDir || '';
  if (t && row.targetFilmDir.toLowerCase().startsWith(t.toLowerCase())) {
    const rel = row.targetFilmDir.slice(t.length).replace(/^[\\/]+/, '');
    return rel ? `${rel}\\${row.newBaseName}` : row.newBaseName;
  }
  return row.targetFilmDir;
}

/** 统一计划入口：任何选片动作最终都汇聚到这里。
 *  不用 disabled 静默挡住按钮 —— 点击后明确告知缺什么，用户不必猜。 */
async function makePlan(dataIds: number[], source: 'group' | 'film' = 'film'): Promise<void> {
  if (!store.targetDir) {
    ElMessage.warning('请先点右上角「选择目标目录」设置归档位置');
    return;
  }
  if (!dataIds.length) {
    ElMessage.warning(source === 'group' ? '请先在左侧勾选要归档的分组' : '请先在右侧勾选要归档的影片');
    return;
  }
  // 进入计划前保存清单视图快照：返回时用户应回到原来的选片位置和勾选内容，
  // 而不是被打回「全部影片 + 顶部 + 重新全选」。
  saveListViewSnapshot();
  const ok = await store.makePlan(props.dbId, [...new Set(dataIds)]);
  if (ok) {
    planV.scrollTop.value = 0;
    // 清空只是为了计划页不残留选中条；快照已存，返回时原样恢复
    entitySel.value = new Set();
    filmSel.value = new Set();
  }
}

/* ---------- 清单视图快照：计划/执行期间保留用户的选片现场 ---------- */
interface ListViewSnapshot {
  entityKey: string;
  entitySel: Set<string>;
  filmSel: Set<number>;
  entityScroll: number;
  filmScroll: number;
}
let listSnapshot: ListViewSnapshot | null = null;

function saveListViewSnapshot(): void {
  listSnapshot = {
    entityKey: activeEntityKey.value,
    entitySel: new Set(entitySel.value),
    filmSel: new Set(filmSel.value),
    entityScroll: entityV.scrollTop.value,
    filmScroll: filmV.scrollTop.value,
  };
}

function restoreListViewSnapshot(): void {
  if (!listSnapshot) return;
  const s = listSnapshot;
  activeEntityKey.value = s.entityKey;
  entitySel.value = s.entitySel;
  filmSel.value = s.filmSel;
  // DOM 在 mode 切回 list 时重建，restore 同时写计算值与 DOM（含 rAF 兜底）
  entityV.restore(s.entityScroll);
  filmV.restore(s.filmScroll);
  listSnapshot = null;
}
function archiveEntities(): void {
  void makePlan(selectedEntityFilms.value.map(f => f.dataId), 'group');
}
function archiveFilmSelection(): void {
  void makePlan(activeEntityFilms.value.filter(f => filmSel.value.has(f.dataId)).map(f => f.dataId), 'film');
}

async function confirmExecute(): Promise<void> {
  const plan = store.plan;
  if (!plan || store.executing) return;
  const n = planSummary.value.ok + planSummary.value.conflict + planSummary.value.warn;
  const message = [
    `将把 ${n} 部影片（${planSummary.value.fileCount} 个文件，${formatBytes(planSummary.value.totalBytes)}）移动到：`,
    plan.targetDir,
    '',
    '· 分段视频/同名字幕/NFO/随片图片目录一并随迁，按模板规范命名',
    '· 若目标存在同名文件自动加 _1 后缀；只读文件执行前放开写权限',
    '· 正在播放的影片会自动停止播放以释放文件',
    store.options.migratePlayback ? '· 播放进度与观看历史将同步迁移到新路径' : '',
    '· 库内路径同步更新；中途取消已完成部分保留',
  ].filter(Boolean).join('\n');
  try {
    await ElMessageBox.confirm(message, '确认执行归档', {
      confirmButtonText: '开始归档',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch { return; }
  await store.execute(plan.planId);
}

async function backToList(): Promise<void> {
  // 执行完成后 lastResult 有值、路径已变，必须刷新清单；
  // 仅生成计划未执行时数据没变，直接回原现场即可（省一次 IPC，也避免无谓重载）。
  const needReload = !!store.lastResult;
  store.resetPlan();
  try {
    if (needReload) await store.load(props.dbId, true);
  } finally {
    // 无论刷新成败都恢复用户原来的选中实体、勾选与滚动位置。
    restoreListViewSnapshot();
  }
}

async function refreshList(): Promise<void> {
  entitySel.value = new Set();
  activeEntityKey.value = '__all__';
  entityV.reset();
  filmV.reset();
  try {
    await store.load(props.dbId, true);
    selectAllActiveFilms();
  } finally {
    entityV.reset();
    filmV.reset();
  }
}

async function pickTarget(): Promise<void> {
  const r = await window.api.resource.pickDir({ title: '选择归档目标目录', defaultPath: store.targetDir || undefined });
  if (r.ok && r.data) {
    store.setTargetDir(r.data);
    ElMessage.success(`归档目标目录：${r.data}`);
  }
}

onMounted(() => { void store.load(props.dbId); });
// 维度切换清理统一在 switchGroupBy() 内完成（含置顶与默认全选），
// 这里不再重复清空 activeEntityKey，否则会覆盖「全部影片 + 右栏全选」的默认态。
watch(keyword, () => {
  // 搜索过滤后实体集合变了，旧勾选/当前实体可能已不存在
  entitySel.value = new Set();
  activeEntityKey.value = '';
  // 右栏全选交给实体重新选中时的 selectAllActiveFilms()
  filmSel.value = new Set();
});
watch(() => props.dbId, (id) => {
  // 换库后 DataID 会复用：勾选与计划、快照必须一起清，防止把旧库现场恢复到新库
  entitySel.value = new Set();
  filmSel.value = new Set();
  activeEntityKey.value = '';
  listSnapshot = null;
  store.resetPlan();
  void store.load(id);
});
// 选项变化影响计划结果：留在计划页时给出提示
watch(() => store.options, () => {
  if (mode.value === 'plan') ElMessage.info('归档设置已变更，建议返回清单重新生成计划');
}, { deep: true });
</script>

<style scoped>
.archive-panel { container-type: inline-size; }

.panel-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--sp-3); flex-wrap: wrap;
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
  flex-shrink: 0;
}
.head-left { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; flex-wrap: wrap; }
.head-right { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46ch; }
.head-search { width: 200px; }
.head-filter { width: 108px; }

/* 设置栏 */
.options-bar {
  display: flex; flex-direction: column; gap: 6px;
  padding: var(--sp-2) var(--sp-4);
  border-bottom: 1px solid color-mix(in srgb, var(--divider-color) 60%, transparent);
  flex-shrink: 0;
}
.opt-row { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; min-width: 0; }
.opt-label {
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide); color: var(--window-muted-fg);
  user-select: none; flex-shrink: 0;
}
.preset-chips { display: inline-flex; gap: 6px; flex-wrap: wrap; min-width: 0; }
.preset-chip {
  padding: 3px 12px; border: 1px solid var(--divider-color); border-radius: var(--r-full);
  background: transparent; color: var(--window-muted-fg);
  font-size: var(--fs-xs); cursor: pointer; user-select: none;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.preset-chip:hover { color: var(--window-fg); border-color: color-mix(in srgb, var(--el-color-primary) 40%, var(--divider-color)); }
.preset-chip.active {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  font-weight: var(--fw-semibold);
}
.preset-note { font-size: var(--fs-2xs); color: var(--fg-warning); }
.opt-template { width: 170px; }
.opt-hint { font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.example-row { border-top: 1px dashed color-mix(in srgb, var(--divider-color) 70%, transparent); padding-top: 6px; }
.example-path {
  font-size: var(--fs-xs); color: var(--el-color-primary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
}

/* 执行中 */
.running-block { padding: var(--sp-6) var(--sp-6) var(--sp-4); flex-shrink: 0; }
.running-msg { margin: var(--sp-3) 0 0; font-size: var(--fs-sm); color: var(--window-muted-fg); }

/* 完成 */
.done-block { padding: var(--sp-4) var(--sp-6); overflow-y: auto; }
.result-cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sp-2); }
.result-card {
  display: flex; flex-direction: column; gap: 2px;
  padding: var(--sp-3) var(--sp-3);
  border: 1px solid var(--divider-color); border-radius: var(--r-md);
  background: color-mix(in srgb, var(--toolbar-bg) 55%, transparent);
}
.result-card .rc-label { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.result-card strong { font-size: var(--fs-xl); color: var(--window-fg); }
.result-card.ok strong { color: var(--fg-success); }
.result-card.bad strong { color: var(--fg-danger); }
.failed-list { margin: var(--sp-3) 0 0; padding: 0; list-style: none; display: grid; gap: 4px; max-height: 220px; overflow-y: auto; }
.failed-list li {
  display: flex; gap: var(--sp-2); align-items: baseline; min-width: 0;
  font-size: var(--fs-xs); color: var(--fg-danger);
}
.failed-list .failed-why { color: var(--window-muted-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.done-actions { display: flex; align-items: center; gap: var(--sp-3); margin-top: var(--sp-4); }
.done-hint { font-size: var(--fs-xs); color: var(--window-muted-fg); }

.skeleton-list { display: flex; flex-direction: column; gap: var(--sp-2); padding: var(--sp-4); }
.skeleton-row { height: 46px; border-radius: var(--r-sm); }

/* ===== 主从双栏实体目录 ===== */
.catalog-split {
  display: flex; gap: var(--sp-3);
  flex: 1 1 auto; min-height: 0;
  padding: var(--sp-3) var(--sp-4) var(--sp-4);
}
.catalog-left, .catalog-right {
  position: relative;
  display: flex; flex-direction: column; min-height: 0;
  border: 1px solid var(--divider-color); border-radius: var(--r-md);
  background: color-mix(in srgb, var(--toolbar-bg) 40%, transparent);
  overflow: hidden;
}
.catalog-left { width: 320px; flex-shrink: 0; }
.catalog-right { flex: 1 1 auto; min-width: 0; }

/* 维度页签 */
.dim-tabs { display: flex; border-bottom: 1px solid var(--divider-color); flex-shrink: 0; }
.dim-tab {
  flex: 1; padding: 7px 0; border: none; background: transparent;
  font-size: var(--fs-xs); color: var(--window-muted-fg); cursor: pointer; user-select: none;
  border-bottom: 2px solid transparent;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.dim-tab:hover { color: var(--window-fg); }
.dim-tab.active {
  color: var(--el-color-primary); font-weight: var(--fw-semibold);
  border-bottom-color: var(--el-color-primary);
}

.cat-colhead {
  display: grid; align-items: center; gap: var(--sp-2);
  padding: var(--sp-1) var(--sp-2);
  border-bottom: 1px solid var(--divider-color);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-wide); color: var(--window-muted-fg);
  flex-shrink: 0;
}
.entity-colhead { grid-template-columns: 24px minmax(0, 1fr) 52px 72px; }
/* 番号固定成列（不再塞在标题里被截断）；标题自适应；位置列让出宽度给可读信息 */
.film-colhead { grid-template-columns: 24px 112px minmax(0, 1fr) 88px minmax(0, 0.9fr); }
.cat-colhead .el-checkbox { height: 16px; }

.cat-viewport { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.list-virtual { position: relative; width: 100%; }
.list-window { position: absolute; top: 0; left: 0; right: 0; will-change: transform; }

.entity-row {
  display: grid; grid-template-columns: 24px minmax(0, 1fr) 52px 72px;
  align-items: center; gap: var(--sp-2);
  height: 40px; box-sizing: border-box; padding: 0 var(--sp-2);
  cursor: pointer;
  border-bottom: 1px solid color-mix(in srgb, var(--divider-color) 55%, transparent);
  transition: background var(--dur-fast) var(--ease-standard);
}
.entity-row:hover { background: color-mix(in srgb, var(--el-color-primary) 6%, transparent); }
.entity-row.active { background: color-mix(in srgb, var(--el-color-primary) 12%, transparent); }
.entity-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--window-fg); }
.entity-row.active .entity-name { font-weight: var(--fw-semibold); }
.entity-count, .entity-size { text-align: right; font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.cat-head {
  display: flex; align-items: center; gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border-bottom: 1px solid var(--divider-color);
  flex-shrink: 0;
}
.cat-title {
  font-size: var(--fs-base); font-weight: var(--fw-semibold); color: var(--window-fg);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto;
}
.cat-head-stat { font-size: var(--fs-xs); color: var(--window-muted-fg); flex-shrink: 0; }

.film-row {
  display: grid; grid-template-columns: 24px 112px minmax(0, 1fr) 88px minmax(0, 0.9fr);
  align-items: center; gap: var(--sp-2);
  height: 52px; box-sizing: border-box; padding: var(--sp-2) var(--sp-2);
  cursor: pointer;
  border-bottom: 1px solid color-mix(in srgb, var(--divider-color) 55%, transparent);
  transition: background var(--dur-fast) var(--ease-standard);
}
.film-row:hover { background: color-mix(in srgb, var(--el-color-primary) 6%, transparent); }
.film-row.is-selected { background: color-mix(in srgb, var(--el-color-primary) 11%, transparent); }
/* 番号：主标识，等宽字体 + 主题色，固定列宽，永不随标题伸缩 */
.row-vid {
  font-size: var(--fs-xs); font-weight: var(--fw-semibold);
  color: var(--el-color-primary); letter-spacing: var(--ls-wide);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.title-cell { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.title-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.row-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--window-fg); }
.row-title-plain { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); flex: 1 1 auto; min-width: 0; }
.seg-tag {
  flex: 0 0 auto; padding: 0 5px; border-radius: var(--r-xs);
  font-size: var(--fs-2xs); color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
}
/* 已归档标识：绿色描边小标签，与「分段」告警标签区分 */
.archived-tag {
  flex: 0 0 auto; padding: 0 5px; border-radius: var(--r-xs);
  font-size: var(--fs-2xs); font-weight: var(--fw-semibold); color: var(--fg-success);
  border: 1px solid color-mix(in srgb, var(--el-color-success) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-success) 10%, transparent);
}
.row-sub { display: flex; align-items: center; gap: 5px; overflow: hidden; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.row-sub span { overflow: hidden; text-overflow: ellipsis; }
/* 用竖线 + 明确前景色，此前用 divider-color 的「·」细点在窄列里像「1-」难以理解 */
.sub-sep { flex: 0 0 auto; color: var(--window-muted-fg); opacity: .7; }
.size-cell strong { font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--window-fg); }
.path-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }

/* 计划视图 */
.plan-wrap { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; padding: 0 var(--sp-4) var(--sp-4); }
.plan-wrap .cat-viewport { border: none; }
/* 7 列：状态 / 番号 / 影片+当前位置 / 大小 / 归档位置 / 文件 / 备注。
   番号独立成列（与清单页一致），列头与行必须严格同列数同顺序。 */
.plan-colhead, .plan-row {
  grid-template-columns: 72px 112px minmax(0, 1.3fr) 88px minmax(0, 1.5fr) 48px minmax(0, 1fr);
}
.plan-row { cursor: default; }
.plan-row.is-error { opacity: .55; }
.status-badge {
  display: inline-flex; justify-content: center; align-items: center;
  padding: 2px 6px; border-radius: var(--r-xs); font-size: var(--fs-2xs);
  color: var(--fg-success); background: color-mix(in srgb, var(--el-color-success) 12%, transparent);
  white-space: nowrap;
}
.film-row.is-conflict .status-badge { color: var(--fg-warning); background: color-mix(in srgb, var(--el-color-warning) 14%, transparent); }
.film-row.is-warn .status-badge { color: var(--fg-warning); background: color-mix(in srgb, var(--el-color-warning) 10%, transparent); }
.film-row.is-error .status-badge { color: var(--fg-danger); background: color-mix(in srgb, var(--el-color-danger) 12%, transparent); }
.move-cell { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
.move-name { font-size: var(--fs-sm); color: var(--window-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.move-flag {
  flex: 0 0 auto; padding: 0 5px; border-radius: var(--r-xs);
  font-size: var(--fs-2xs); color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
}
.move-flag.ro { color: var(--window-muted-fg); background: color-mix(in srgb, var(--window-muted-fg) 12%, transparent); }
.files-cell { text-align: right; font-size: var(--fs-sm); color: var(--window-fg); }
.note-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-2xs); color: var(--window-muted-fg); }
.plan-error { margin: var(--sp-2) 0 0; flex-shrink: 0; }

/* 浮层选择条（三处共用） */
.selection-bar {
  position: absolute; left: 0; right: 0; bottom: var(--sp-3);
  width: max-content; max-width: calc(100% - 24px); margin: 0 auto;
  display: flex; align-items: center; gap: var(--sp-3);
  padding: 6px var(--sp-3);
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 32%, var(--divider-color));
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--toolbar-bg) 94%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  z-index: 4;
}
.sel-count { font-size: var(--fs-xs); color: var(--window-muted-fg); white-space: nowrap; }
.sel-count strong { color: var(--el-color-primary); font-weight: var(--fw-semibold); }
.selbar-enter-active, .selbar-leave-active {
  transition: opacity var(--dur-fast) var(--ease-standard), transform var(--dur-fast) var(--ease-standard);
}
.selbar-enter-from, .selbar-leave-to { opacity: 0; transform: translateY(8px); }

@container (max-width: 960px) {
  .catalog-split { flex-direction: column; }
  .catalog-left { width: auto; max-height: 40%; }
  /* 仅清单页右栏：隐藏位置列。必须限定 .catalog-right —— 计划页的行也带
     .film-row，泛选会把计划页 6 列压成 4 列，列头与内容错位、看不清信息。 */
  .film-colhead, .catalog-right .film-row { grid-template-columns: 24px 104px minmax(0, 1fr) 80px; }
  .catalog-right .col-path, .catalog-right .path-cell { display: none; }
  /* 计划页：保持 7 列，按比例收窄（列头与行同步） */
  .plan-colhead, .plan-row {
    grid-template-columns: 64px 100px minmax(0, 1.2fr) 76px minmax(0, 1.3fr) 40px minmax(0, 0.9fr);
  }
}
@container (max-width: 620px) {
  /* 极窄窗口再让出大小列，番号 + 标题始终可见（同样只作用于清单页） */
  .film-colhead, .catalog-right .film-row { grid-template-columns: 24px 96px minmax(0, 1fr); }
  .catalog-right .col-size, .catalog-right .size-cell { display: none; }
  /* 计划页：隐藏大小/文件/备注，保留 状态 / 番号 / 影片 / 归档位置 4 列 */
  .plan-colhead, .plan-row {
    grid-template-columns: 60px 92px minmax(0, 1fr) minmax(0, 1.2fr);
  }
  .plan-colhead .col-size, .plan-row .size-cell,
  .plan-colhead .col-files, .plan-row .files-cell,
  .plan-colhead .col-note, .plan-row .note-cell { display: none; }
}
</style>
