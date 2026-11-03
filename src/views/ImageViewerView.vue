<!--
  图片查看器 ImageViewerView.vue（对应 Window_ImageViewer）
  03-核心业务功能.md §B10
  功能：全屏浏览、缩放(10-400%)、旋转(±90°)、上一张/下一张、可拖动平移
--><template>
  <div class="iv-root">
    <TitleBar title="图片查看器" />
    <div class="iv-body">
      <!-- 顶栏工具栏 -->
      <div class="iv-toolbar">
        <el-button-group>
          <el-button :icon="ZoomOut" :disabled="scale <= 0.1" @click="scale = Math.max(0.1, scale - 0.1)">缩小</el-button>
          <el-button @click="scale = 1">100%</el-button>
          <el-button :icon="ZoomIn" :disabled="scale >= 4" @click="scale = Math.min(4, scale + 0.1)">放大</el-button>
          <el-button @click="fitScreen = !fitScreen">{{ fitScreen ? '实际大小' : '适应屏幕' }}</el-button>
        </el-button-group>
        <el-button-group class="rot-group">
          <el-button :icon="RefreshLeft" @click="rotation = (rotation - 90 + 360) % 360">左转 90°</el-button>
          <el-button :icon="RefreshRight" @click="rotation = (rotation + 90) % 360">右转 90°</el-button>
          <el-button @click="rotation = 0; scale = 1;">重置</el-button>
        </el-button-group>
        <div style="flex:1" />
        <el-button :icon="Download" @click="onDownload">下载</el-button>
        <el-button :icon="Close" type="danger" plain @click="onClose">关闭</el-button>
      </div>

      <!-- 图片画布 -->
      <div class="iv-stage" ref="stageRef"
           @mousedown="onPanStart"
           @wheel.prevent="onWheel">
        <div class="iv-img-wrap"
          :style="imgWrapStyle"
          :class="{ 'fit-screen': fitScreen }">
          <!-- TIFF 之类 Chromium 解不了的格式（图片库能扫进来，但 <img> 只会给一张破图）
               提前拦掉，给出可行动的提示，而不是等 load 失败后弹「加载失败」 -->
          <img v-if="decodable" :src="src" draggable="false" @error="onImgErr" />
          <div v-else-if="src" class="iv-unsupported">
            <el-empty :description="`浏览器不支持直接预览 ${srcExt}，可用「下载」保存后在外部看图软件中打开`" />
          </div>
          <el-empty v-else description="无图片" />
        </div>
      </div>

      <!-- 底部缩略图带 -->
      <div class="iv-strip" v-if="list.length > 1">
        <el-scrollbar>
          <div class="thumbs">
            <div
              v-for="(s, i) in list"
              :key="i"
              class="thumb"
              :class="{ active: i === curIdx }"
              tabindex="0"
              :aria-label="`第 ${i + 1} 张`"
              @click="curIdx = i"
              @keydown.enter.prevent="curIdx = i">
              <img :src="s" />
            </div>
          </div>
        </el-scrollbar>
      </div>

      <!-- 左右导航按钮 -->
      <button v-if="curIdx > 0" type="button" class="nav-btn prev" aria-label="上一张" @click="curIdx--" title="上一张 (←)">
        <el-icon :size="28"><CaretLeft /></el-icon>
      </button>
      <button v-if="curIdx < list.length - 1" type="button" class="nav-btn next" aria-label="下一张" @click="curIdx++" title="下一张 (→)">
        <el-icon :size="28"><CaretRight /></el-icon>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  ZoomIn, ZoomOut, RefreshLeft, RefreshRight, Download, Close, CaretLeft, CaretRight
} from '@element-plus/icons-vue';
import TitleBar from '@/components/layout/TitleBar.vue';
import { useApi } from '@/composables/use-api';
import { runAction } from '@/composables/use-async-action';
import { hasImageExt, isDecodableImage } from '@/utils/image.utils';

const route = useRoute();
const router = useRouter();
const { api, hasApi } = useApi();
const stageRef = ref<HTMLElement | null>(null);

const list = ref<string[]>([]);
const curIdx = ref(0);
const scale = ref(1);
const rotation = ref(0);
const fitScreen = ref(true);
const panX = ref(0);
const panY = ref(0);
const panning = ref(false);
const panStart = ref({ x: 0, y: 0 });

/** 当前显示的地址由列表 + 下标派生，不单独存一份 —— 两处赋值容易漏同步 */
const src = computed(() => list.value[curIdx.value] || '');
/** 能否交给 <img>；远程地址无从判断，isDecodableImage 一律放行 */
const decodable = computed(() => isDecodableImage(src.value));
/** 不可预览时提示用的扩展名（大写、带点） */
const srcExt = computed(() => {
  const m = /\.([a-z0-9]{2,5})$/i.exec(src.value.split(/[?#]/)[0] || '');
  return m ? '.' + m[1].toUpperCase() : '该格式';
});

watch(curIdx, () => {
  // 换图时复位取景，否则上一张的缩放/旋转/平移会糊到下一张上
  scale.value = 1; rotation.value = 0; panX.value = panY.value = 0;
});
const imgWrapStyle = computed(() => ({
  transform: `translate(${panX.value}px, ${panY.value}px) scale(${scale.value}) rotate(${rotation.value}deg)`,
  transition: panning.value ? 'none' : 'transform var(--dur-base) var(--ease-smooth)',
}));

function onWheel(e: WheelEvent) {
  const delta = -Math.sign(e.deltaY) * 0.1;
  scale.value = Math.max(0.1, Math.min(4, scale.value + delta));
  if (scale.value !== 1) fitScreen.value = false;
}
function onPanStart(e: MouseEvent) {
  if (e.button !== 0) return;
  panning.value = true;
  panStart.value = { x: e.clientX - panX.value, y: e.clientY - panY.value };
  const move = (ev: MouseEvent) => { panX.value = ev.clientX - panStart.value.x; panY.value = ev.clientY - panStart.value.y; };
  const up = () => { panning.value = false; window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}
function onImgErr() { ElMessage.warning('图片加载失败'); }
/** 下载/另存当前图片：先选保存位置，再由主进程落盘 */
async function onDownload(): Promise<void> {
  const cur = src.value;
  if (!cur) { ElMessage.warning('没有可保存的图片'); return; }
  if (!hasApi || !api?.dialog?.saveFile || !api?.videoOps?.saveImage) {
    ElMessage.info('当前环境不支持保存文件');
    return;
  }
  // 取一个合理的默认文件名：本地路径/URL 的末段，去掉查询串
  let base = '';
  try {
    const noQuery = cur.split(/[?#]/)[0];
    base = decodeURIComponent(noQuery.split(/[\\/]/).pop() || '');
  } catch { base = ''; }
  if (!hasImageExt(base)) base = base ? `${base}.jpg` : 'image.jpg';

  const ext = (base.split('.').pop() || 'jpg').toLowerCase();
  // 文件选择框保持手写：取消不是失败，不能走统一提示
  const r: any = await api.dialog.saveFile({
    title: '保存图片',
    defaultName: base,
    filters: [{ name: '图片', extensions: [ext] }],
  }).catch(() => null);
  if (!r?.ok || !r.data) return; // 用户取消

  const target = String(r.data);
  await runAction(() => api.videoOps.saveImage(cur, target), {
    label: '保存图片', success: '已保存：' + target,
  });
}
function onClose() { router.back(); }

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') onClose();
  else if (e.key === 'ArrowLeft' && curIdx.value > 0) curIdx.value--;
  else if (e.key === 'ArrowRight' && curIdx.value < list.value.length - 1) curIdx.value++;
  else if (e.key === '+') scale.value = Math.min(4, scale.value + 0.1);
  else if (e.key === '-') scale.value = Math.max(0.1, scale.value - 0.1);
  else if (e.key === '0') { scale.value = 1; rotation.value = 0; }
}

onMounted(() => {
  // 画廊列表：list 可能是数组（路由重复键）或单个字符串（IV-1 修复：此前按 string[] 强转永远为空）
  const rawList = route.query.list;
  const urls: string[] = Array.isArray(rawList)
    ? rawList.map(String)
    : (typeof rawList === 'string' && rawList ? [rawList] : []);
  const q = (route.query.src as string) || '';
  list.value = q && !urls.includes(q) ? [q, ...urls] : urls;
  if (list.value.length === 0 && q) list.value = [q];
  curIdx.value = Math.max(0, list.value.indexOf(q));
  // 键盘导航挂到 window：根 div 不可聚焦，@keydown 永远收不到事件（IV-2 修复）
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
});
</script>

<style scoped>
.iv-root {
  width: 100%; height: 100%; flex: 1; min-width: 0; min-height: 0;
  display: flex; flex-direction: column;
  background: #111; color: #fff; overflow: hidden;
}
.iv-body { flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; position:relative; }

/* 这是一个恒暗的看图环境：标题栏必须随之转暗，
   否则浅色主题下顶上会浮着一条白条，破坏沉浸感 */
.iv-root :deep(.title-bar) {
  background: #171717;
  border-bottom-color: #2a2a2a;
  color: #fff;
}
.iv-root :deep(.tb-title) { color: rgba(255, 255, 255, .72); }
.iv-root :deep(.tb-btn) { color: rgba(255, 255, 255, .72); }
.iv-root :deep(.tb-btn:hover) { background: rgba(255, 255, 255, .10); color: #fff; }
.iv-root :deep(.tb-btn.close:hover) { background: var(--el-color-danger); color: #fff; }

.iv-toolbar {
  display: flex; align-items: center; gap: var(--sp-2);
  padding: var(--sp-3) var(--sp-4);
  background: #1a1a1a; border-bottom: 1px solid #2a2a2a;
  flex-shrink: 0;
}
.rot-group { margin-left: var(--sp-3); }

/* 舞台：中心微亮的暗场，比纯黑更像画廊 */
.iv-stage {
  flex: 1; min-height: 0;
  background:
    radial-gradient(120% 90% at 50% 42%, #17171a 0%, #0b0b0c 58%, #000 100%);
  display: flex; align-items: center; justify-content: center;
  overflow: hidden; cursor: grab;
}
.iv-stage:active { cursor: grabbing; }
.iv-img-wrap {
  transform-origin: center center; will-change: transform;
  max-width: 100%; max-height: 100%;
  display: flex; align-items: center; justify-content: center;
  transition: transform var(--dur-base) var(--ease-smooth);
}
.iv-img-wrap.fit-screen img { max-width: 96vw; max-height: 70vh; object-fit: contain; }

/* 不支持格式（tif/tiff）的占位：与图片同处居中，但不要阴影 —— 它是一段提示，不是一张图 */
.iv-unsupported {
  max-width: 60vw;
  padding: var(--sp-5, 20px) var(--sp-6, 24px);
  border: 1px dashed var(--stroke-default, #2a2a2a);
  border-radius: var(--r-md, 10px);
  color: var(--window-muted-fg, #656a70);
}
.iv-unsupported :deep(.el-empty__description p) { line-height: 1.7; }
.iv-img-wrap img {
  max-width: 100%; max-height: 100%; object-fit: contain; user-select: none;
  border-radius: var(--r-sm);
  box-shadow: 0 18px 50px rgba(0, 0, 0, .6);
}

.iv-strip {
  height: 100px; background: #1a1a1a; border-top: 1px solid #2a2a2a; flex-shrink: 0;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, .22) transparent;
}
.iv-strip::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, .22); }
.iv-strip .thumbs { display: flex; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4); }
.iv-strip .thumb {
  width: 140px; height: 80px; flex-shrink: 0;
  border-radius: var(--r-md); overflow: hidden;
  background: #000; border: 2px solid transparent; cursor: pointer;
  opacity: .68;
  transition: opacity var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.iv-strip .thumb:hover { opacity: 1; transform: translateY(-2px); }
.iv-strip .thumb:focus-visible { outline: 2px solid var(--el-color-primary, #409eff); outline-offset: 2px; }
.iv-strip .thumb.active {
  border-color: var(--el-color-primary);
  opacity: 1;
  box-shadow: 0 0 0 3px rgba(64, 158, 255, .22);
}
.iv-strip .thumb img { width: 100%; height: 100%; object-fit: cover; }

.nav-btn {
  position: absolute; top: 50%; transform: translateY(-50%);
  width: 48px; height: 48px; border-radius: var(--r-full);
  /* 实心半透明底而不是 backdrop-filter：这两个按钮会随 curIdx 变化出现/消失，
     毛玻璃在浮层出现的那一帧有概率先合成一片高亮，看着就是「闪一下」。 */
  background: rgba(18, 18, 22, .58);
  border: none; color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 6px 20px rgba(0, 0, 0, .35);
  transition: background var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring),
              opacity var(--dur-fast) var(--ease-standard);
}
.nav-btn:hover { background: rgba(64, 158, 255, .58); transform: translateY(-50%) scale(1.06); }
.nav-btn:active { transform: translateY(-50%) scale(.94); }
.nav-btn:focus-visible { outline: 2px solid var(--el-color-primary, #409eff); outline-offset: 2px; }
.nav-btn.prev { left: 24px; }
.nav-btn.next { right: 24px; }

:deep(.el-button) { --el-button-bg-color: #2a2a2a; --el-button-text-color: #fff; --el-button-border-color: #444; }

/* 响应式：窄屏隐藏旋转组文字负担，缩小左右导航 */
@media (max-width: 720px) {
  .iv-toolbar { flex-wrap: wrap; }
  .rot-group { margin-left: 0; }
  .nav-btn { width: 40px; height: 40px; }
  .nav-btn.prev { left: 10px; }
  .nav-btn.next { right: 10px; }
}
</style>
