<!--
  SubtitleSearchDialog.vue - 内置播放器的远程字幕搜索面板
  ------------------------------------------------------------
  移植 other-func2 的字幕搜索体验：迅雷 shoulei 接口按番号搜索 →
  预览（文本类前 60 行）/ 下载到视频同目录同基名 → 下载完成自动挂载
  mpv 字幕（mpv:subtitle），下次播放由 --sub-auto=all 自动加载。
-->
<template>
  <Teleport to="body">
    <div v-if="state.open" class="ssdlg-overlay" @click.self="close">
      <div class="ssdlg-panel" role="dialog" aria-modal="true">
        <div class="ssdlg-head">
          <div class="ssdlg-title">搜索字幕<span v-if="state.code" class="ssdlg-code ds-num">{{ state.code }}</span></div>
          <button class="ssdlg-close" type="button" title="关闭" @click="close">×</button>
        </div>
        <div class="ssdlg-body">
          <div v-if="state.loading" class="ssdlg-status">正在搜索字幕…</div>
          <div v-else-if="state.error" class="ssdlg-status is-error">{{ state.error }}</div>
          <div v-else-if="!state.items.length" class="ssdlg-status">未找到相关字幕</div>

          <template v-else>
            <!-- 预览层 -->
            <div v-if="preview.open" class="ssdlg-preview">
              <div class="ssdlg-preview-head">
                <span>{{ preview.name }}</span>
                <button class="ssdlg-close" type="button" @click="preview.open = false">×</button>
              </div>
              <pre class="ssdlg-preview-text">{{ preview.lines.join('\n') }}</pre>
            </div>

            <div class="ssdlg-list">
              <div v-for="(it, i) in state.items" :key="it.url + i" class="ssdlg-row">
                <div class="ssdlg-name" :title="it.name">
                  {{ it.name }}
                  <span v-if="it.size" class="ds-num ssdlg-size">{{ it.size }}</span>
                </div>
                <span class="ssdlg-ext">{{ it.ext || 'file' }}</span>
                <div class="ssdlg-ops">
                  <el-button size="small" :disabled="busy[i]" @click="doPreview(it, i)">预览</el-button>
                  <el-button size="small" type="primary" :loading="dl[i]" @click="doDownload(it, i)">
                    {{ dl[i] ? '下载中' : (done[i] ? '已下载' : '下载') }}
                  </el-button>
                </div>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { reactive } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';

const { api, hasApi } = useApi();

interface SubItem { name: string; ext: string; url: string; size?: string }

const state = reactive({
  open: false,
  loading: false,
  error: '',
  code: '',
  items: [] as SubItem[],
  videoPath: '',
});
const busy = reactive<Record<number, boolean>>({});
const dl = reactive<Record<number, boolean>>({});
const done = reactive<Record<number, boolean>>({});
const preview = reactive({ open: false, name: '', lines: [] as string[] });

function open(videoPath: string): void {
  if (!hasApi || !api?.player?.subtitleSearch) {
    ElMessage.warning('当前环境不支持字幕搜索');
    return;
  }
  state.videoPath = String(videoPath || '');
  if (!state.videoPath) {
    ElMessage.warning('没有正在播放的本地视频');
    return;
  }
  state.open = true;
  state.error = '';
  state.items = [];
  state.code = '';
  preview.open = false;
  void doSearch();
}

async function doSearch(): Promise<void> {
  state.loading = true;
  state.error = '';
  try {
    const r = await api.player.subtitleSearch(state.videoPath);
    const d = (r as any)?.data;
    if (d?.code) state.code = d.code;
    state.items = d?.items || [];
    if (!state.items.length) state.error = '';
  } catch (e: any) {
    state.error = String(e?.message || e || '搜索失败');
  } finally {
    state.loading = false;
  }
}

async function doPreview(it: SubItem, i: number): Promise<void> {
  if (!['ass', 'srt', 'ssa', 'vtt'].includes(it.ext)) {
    ElMessage.info(`${it.ext || '该'} 类型不支持预览，可直接下载`);
    return;
  }
  busy[i] = true;
  try {
    const r = await api.player.subtitlePreview({ name: it.name, ext: it.ext, url: it.url });
    const d = (r as any)?.data;
    preview.name = it.name;
    preview.lines = d?.lines || [];
    preview.open = true;
  } catch (e: any) {
    ElMessage.warning(String(e?.message || e || '预览失败'));
  } finally {
    busy[i] = false;
  }
}

const emit = defineEmits<{ downloaded: [file: string] }>();

async function doDownload(it: SubItem, i: number): Promise<void> {
  dl[i] = true;
  try {
    const r = await api.player.subtitleDownload({
      videoPath: state.videoPath, name: it.name, ext: it.ext, url: it.url,
    });
    const d = (r as any)?.data;
    if (!d?.file) throw new Error('下载失败');
    done[i] = true;
    emit('downloaded', d.file);
  } catch (e: any) {
    ElMessage.warning(String(e?.message || e || '下载失败'));
  } finally {
    dl[i] = false;
  }
}

function close(): void {
  state.open = false;
  preview.open = false;
}

defineExpose({ open });
</script>

<style scoped>
.ssdlg-overlay { position: fixed; inset: 0; z-index: 3000; background: rgba(0, 0, 0, .5); display: flex; align-items: center; justify-content: center; }
.ssdlg-panel { width: min(680px, 92vw); max-height: 76vh; display: flex; flex-direction: column; background: var(--window-bg, #1f1f23); border: 1px solid var(--divider-color); border-radius: 12px; overflow: hidden; }
.ssdlg-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 16px; border-bottom: 1px solid var(--divider-color); flex-shrink: 0; }
.ssdlg-title { font-size: 15px; font-weight: 600; color: var(--window-fg); display: flex; align-items: center; gap: 8px; }
.ssdlg-code { padding: 1px 8px; border-radius: 999px; background: color-mix(in srgb, var(--el-color-primary) 14%, transparent); color: var(--el-color-primary); font-size: 12px; }
.ssdlg-close { border: none; background: transparent; color: var(--window-muted-fg); font-size: 18px; cursor: pointer; line-height: 1; }
.ssdlg-close:hover { color: var(--el-color-danger); }
.ssdlg-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 16px; }
.ssdlg-status { padding: 28px 0; text-align: center; color: var(--window-muted-fg); }
.ssdlg-status.is-error { color: var(--el-color-danger); }
.ssdlg-list { display: flex; flex-direction: column; gap: 6px; }
.ssdlg-row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border: 1px solid var(--divider-color); border-radius: 8px; }
.ssdlg-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--window-fg); font-size: 13px; }
.ssdlg-size { color: var(--window-muted-fg); font-size: 11px; margin-left: 6px; }
.ssdlg-ext { flex: 0 0 auto; padding: 1px 7px; border-radius: 999px; font-size: 11px; text-transform: uppercase; color: var(--el-color-primary); background: color-mix(in srgb, var(--el-color-primary) 12%, transparent); }
.ssdlg-ops { flex: 0 0 auto; display: flex; gap: 6px; }
.ssdlg-preview { border: 1px solid var(--divider-color); border-radius: 8px; overflow: hidden; margin-bottom: 10px; }
.ssdlg-preview-head { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px; background: var(--tabbar-bg, rgba(127,127,127,.08)); font-size: 12px; color: var(--window-sub-fg); }
.ssdlg-preview-text { margin: 0; padding: 10px 12px; max-height: 200px; overflow-y: auto; font-size: 12px; line-height: 1.5; color: var(--window-sub-fg); white-space: pre-wrap; word-break: break-all; }
</style>
