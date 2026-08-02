<!-- 任务面板（占位）：截图/扫描/下载/导入/补全/导出6种任务 -->
<template>
  <div class="task-panel w-full h-full min-w-0 min-h-0 flex-col flex">
    <div class="tabs-wrap">
      <el-tabs v-model="kind" size="small">
        <el-tab-pane name="all"      label="全部任务" />
        <el-tab-pane name="screenshot" label="截图" />
        <el-tab-pane name="scan"       label="扫描" />
        <el-tab-pane name="download"   label="下载" />
        <el-tab-pane name="import"     label="导入" />
        <el-tab-pane name="scrape"     label="补全" />
        <el-tab-pane name="export"     label="导出" />
      </el-tabs>
    </div>
    <div class="body flex-1 min-h-0 overflow-auto p-10">
      <el-table :data="filtered" stripe height="100%">
        <el-table-column label="状态" width="96" align="center">
          <template #default="{row}">
            <el-tag size="small" :type="tagType(row.state)" effect="light" round>{{ stateText(row.state) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="类型" width="100">
          <template #default="{row}">{{ kindLabel(row.kind) }}</template>
        </el-table-column>
        <el-table-column prop="name" label="任务名" min-width="260" show-overflow-tooltip />
        <el-table-column label="进度" min-width="200">
          <template #default="{row}">
            <el-progress :percentage="row.progress" :status="progStatus(row.state)" :stroke-width="6" />
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建时间" width="170" />
        <el-table-column label="操作" width="140" align="right">
          <template #default="{row}">
            <el-button v-if="row.state==='running'" size="small" text type="warning" @click="row.state='paused'">暂停</el-button>
            <el-button v-if="row.state==='paused'"  size="small" text type="primary" @click="row.state='running'">继续</el-button>
            <el-button v-if="row.state==='done'"    size="small" text type="success" @click="openResult(row)">查看</el-button>
            <el-button size="small" text type="danger" @click="remove(row)">移除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-empty v-if="!filtered.length" description="暂无任务" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';

const kind = ref('all');
type K = 'screenshot'|'scan'|'download'|'import'|'scrape'|'export';
type S = 'pending'|'running'|'paused'|'done'|'fail';
interface TaskRow { id:number; kind:K; name:string; progress:number; state:S; createdAt:string; }

const rows = ref<TaskRow[]>([]);
const LABELS: Record<K,string> = { screenshot:'截图', scan:'扫描', download:'下载', import:'导入', scrape:'补全', export:'导出' };
function kindLabel(k:K){ return LABELS[k]; }
function stateText(s:S){ return ({pending:'等待中',running:'进行中',paused:'已暂停',done:'完成',fail:'失败'} as const)[s]; }
const TAG_TYPES = {pending:'info',running:'primary',paused:'warning',done:'success',fail:'danger'} as const;
function tagType(s:S): (typeof TAG_TYPES)[S] { return TAG_TYPES[s]; }
const PROG_TYPES = {pending:'',running:'warning',paused:'warning',done:'success',fail:'exception'} as const;
function progStatus(s:S): ''|'success'|'warning'|'exception' { return PROG_TYPES[s]; }

onMounted(() => {
  if (rows.value.length) return;
  const sample: TaskRow[] = [
    { id:1, kind:'scan',       name:'扫描新增 - D:/Video/New',          progress:62, state:'running', createdAt:'2025-01-01 10:12'},
    { id:2, kind:'scrape',     name:'补全封面信息 (50部)',              progress:30, state:'running', createdAt:'2025-01-01 10:14'},
    { id:3, kind:'download',   name:'下载缩略图 SSNI-001 ~ SSNI-050',   progress:100,state:'done',    createdAt:'2024-12-30 20:15'},
    { id:4, kind:'screenshot', name:'生成预览图 100部',                 progress:40, state:'paused',  createdAt:'2024-12-30 22:00'},
    { id:5, kind:'export',     name:'导出 HTML 目录',                    progress:100,state:'done',    createdAt:'2024-12-28 16:00'},
    { id:6, kind:'import',     name:'从旧版 Jvedio 导入演员数据',        progress:15, state:'fail',    createdAt:'2024-12-28 14:00'},
  ];
  rows.value = sample;
});

const filtered = computed(() => kind.value === 'all' ? rows.value : rows.value.filter(r => r.kind === kind.value));

function openResult(r: TaskRow){ ElMessage.success(`打开任务结果：${r.name}`); }
function remove(r: TaskRow){ rows.value = rows.value.filter(x => x.id !== r.id); }
</script>

<style scoped>
.w-full { width: 100%; }
.h-full { height: 100%; }
.flex-col { flex-direction: column; }
.flex { display: flex; }
.flex-1 { flex: 1; }
.min-w-0 { min-width: 0; }
.min-h-0 { min-height: 0; }
.overflow-auto { overflow: auto; }
.p-10 { padding: 10px; }
.tabs-wrap { padding: 8px 12px 0; border-bottom: 1px solid var(--divider-color); background: var(--tabbar-bg); flex-shrink: 0; }
</style>