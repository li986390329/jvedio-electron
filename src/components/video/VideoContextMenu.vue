<!--
  视频卡片右键菜单 VideoContextMenu.vue
  对齐旧版 Jvedio 右键菜单项：
    立即同步(S) / 高级同步 / 修改信息(U) / 扩展功能(W) / 加入清单(X) /
    标签管理(Y) / 打开位置 / 打开网址(W) / 复制文件(C) / 清空信息 /
    删除信息(D) / 删除文件(T)
-->
<template>
  <Teleport to="body">
    <Transition name="ctx-fade">
      <div
        v-if="visible"
        class="ctx-overlay"
        @click="close"
        @contextmenu.prevent="close"
        @keydown.esc="close">
        <div
          ref="menuRef"
          class="ctx-menu"
          :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
          @click.stop>

          <!-- 播放：按设置走内置播放器或外部播放器 -->
          <div class="ctx-item" @click="act('play')">
            <el-icon :size="16"><VideoPlay /></el-icon>
            <span class="ctx-label">播放(P)</span>
            <span class="ctx-shortcut">P</span>
          </div>

          <!-- 用外部播放器打开：绕过设置，始终可用（内置播放器降级通路） -->
          <div class="ctx-item" @click="act('playExternal')">
            <el-icon :size="16"><Monitor /></el-icon>
            <span class="ctx-label">用外部播放器打开</span>
          </div>

          <div class="ctx-divider" />

          <!-- 立即同步 -->
          <div class="ctx-item" @click="act('sync')">
            <el-icon :size="16"><Refresh /></el-icon>
            <span class="ctx-label">立即同步(S)</span>
            <span class="ctx-shortcut">S</span>
          </div>

          <!-- 高级同步（子菜单） -->
          <div
            class="ctx-item has-sub"
            @mouseenter="onSubEnter('advSync', $event)"
            @mouseleave="onSubLeave('advSync')">
            <el-icon :size="16"><RefreshRight /></el-icon>
            <span class="ctx-label">高级同步</span>
            <span class="ctx-arrow">▸</span>
            <Transition name="ctx-fade">
              <div v-if="showAdvSyncSub" class="ctx-submenu" :style="subStyle('advSync')">
                <div class="ctx-item" @click.stop="act('advSync', { downloadPreview: false })">
                  <el-icon :size="14"><Document /></el-icon>
                  <span class="ctx-label">仅同步信息</span>
                </div>
                <div class="ctx-item" @click.stop="act('advSync', { downloadPreview: true })">
                  <el-icon :size="14"><Picture /></el-icon>
                  <span class="ctx-label">完整同步（含图片）</span>
                </div>
                <div class="ctx-item" @click.stop="act('advSync', { downloadPreview: true, force: true })">
                  <el-icon :size="14"><RefreshRight /></el-icon>
                  <span class="ctx-label">强制重新同步</span>
                </div>
              </div>
            </Transition>
          </div>

          <!-- 离线生成中文字幕 -->
          <div class="ctx-item" @click="act('subtitle')">
            <el-icon :size="16"><ChatDotSquare /></el-icon>
            <span class="ctx-label">生成中文字幕</span>
          </div>

          <div class="ctx-divider" />

          <!-- 修改信息 -->
          <div class="ctx-item" @click="act('edit')">
            <el-icon :size="16"><Edit /></el-icon>
            <span class="ctx-label">修改信息(U)</span>
            <span class="ctx-shortcut">U</span>
          </div>

          <!-- 扩展功能（子菜单） -->
          <div
            class="ctx-item has-sub"
            @mouseenter="onSubEnter('ext', $event)"
            @mouseleave="onSubLeave('ext')">
            <el-icon :size="16"><SetUp /></el-icon>
            <span class="ctx-label">扩展功能</span>
            <span class="ctx-arrow">▸</span>
            <Transition name="ctx-fade">
              <div v-if="showExtSub" class="ctx-submenu" :style="subStyle('ext')">
                <div class="ctx-item" @click.stop="act('extNfo')">
                  <el-icon :size="14"><DocumentCopy /></el-icon>
                  <span class="ctx-label">生成 NFO</span>
                </div>
                <div class="ctx-item" @click.stop="act('extCopyPath')">
                  <el-icon :size="14"><Link /></el-icon>
                  <span class="ctx-label">复制路径到剪贴板</span>
                </div>
                <div class="ctx-item" @click.stop="act('extOpenLocation')">
                  <el-icon :size="14"><FolderOpened /></el-icon>
                  <span class="ctx-label">在资源管理器打开</span>
                </div>
              </div>
            </Transition>
          </div>

          <!-- FFmpeg 工具（子菜单）：压缩 / 截图 / GIF / 媒体信息 -->
          <div
            class="ctx-item has-sub"
            @mouseenter="onSubEnter('ff', $event)"
            @mouseleave="onSubLeave('ff')">
            <el-icon :size="16"><VideoCamera /></el-icon>
            <span class="ctx-label">FFmpeg 工具</span>
            <span class="ctx-arrow">▸</span>
            <Transition name="ctx-fade">
              <div v-if="showFfSub" class="ctx-submenu" :style="subStyle('ff')">
                <div class="ctx-item" @click.stop="act('ffCompress')">
                  <el-icon :size="14"><Coin /></el-icon>
                  <span class="ctx-label">无损压缩…</span>
                </div>
                <div class="ctx-item" @click.stop="act('ffTrim')">
                  <el-icon :size="14"><Scissor /></el-icon>
                  <span class="ctx-label">截断片头（去广告）…</span>
                </div>
                <div class="ctx-item" @click.stop="act('ffScreenshot')">
                  <el-icon :size="14"><Camera /></el-icon>
                  <span class="ctx-label">生成截图</span>
                </div>
                <div class="ctx-item" @click.stop="act('ffGif')">
                  <el-icon :size="14"><Film /></el-icon>
                  <span class="ctx-label">生成 GIF 预览</span>
                </div>
                <div class="ctx-divider" />
                <div class="ctx-item" @click.stop="act('ffMediaInfo')">
                  <el-icon :size="14"><InfoFilled /></el-icon>
                  <span class="ctx-label">查看媒体信息</span>
                </div>
              </div>
            </Transition>
          </div>

          <!-- 加入清单 -->
          <div class="ctx-item" @click="act('addToList')">
            <el-icon :size="16"><List /></el-icon>
            <span class="ctx-label">加入清单</span>
            <span class="ctx-shortcut">X</span>
          </div>

          <!-- 标签管理 -->
          <div class="ctx-item" @click="act('tagManage')">
            <el-icon :size="16"><PriceTag /></el-icon>
            <span class="ctx-label">标签管理</span>
            <span class="ctx-shortcut">Y</span>
          </div>

          <div class="ctx-divider" />

          <!-- 打开位置（子菜单） -->
          <div
            class="ctx-item has-sub"
            @mouseenter="onSubEnter('openLoc', $event)"
            @mouseleave="onSubLeave('openLoc')">
            <el-icon :size="16"><FolderOpened /></el-icon>
            <span class="ctx-label">打开位置</span>
            <span class="ctx-arrow">▸</span>
            <!-- 子菜单 -->
            <Transition name="ctx-fade">
              <div v-if="showOpenLocSub" class="ctx-submenu" :style="subStyle('openLoc')">
                <div class="ctx-item" @click.stop="act('openLocation', 'video')">
                  <el-icon :size="14"><Folder /></el-icon>
                  <span class="ctx-label">视频目录</span>
                </div>
                <div class="ctx-item" @click.stop="act('openLocation', 'image')">
                  <el-icon :size="14"><Picture /></el-icon>
                  <span class="ctx-label">图片目录</span>
                </div>
              </div>
            </Transition>
          </div>

          <!-- 打开网址 -->
          <div class="ctx-item" @click="act('openWeb')">
            <el-icon :size="16"><Link /></el-icon>
            <span class="ctx-label">打开网址(W)</span>
            <span class="ctx-shortcut">W</span>
          </div>

          <!-- 复制文件 -->
          <div class="ctx-item" @click="act('copyFile')">
            <el-icon :size="16"><CopyDocument /></el-icon>
            <span class="ctx-label">复制文件(C)</span>
            <span class="ctx-shortcut">C</span>
          </div>

          <div class="ctx-divider" />

          <!-- 清空信息 -->
          <div class="ctx-item" @click="act('clearInfo')">
            <el-icon :size="16"><Delete /></el-icon>
            <span class="ctx-label">清空信息</span>
          </div>

          <!-- 删除信息 -->
          <div class="ctx-item danger" @click="act('deleteInfo')">
            <el-icon :size="16"><WarningFilled /></el-icon>
            <span class="ctx-label">删除信息(D)</span>
            <span class="ctx-shortcut">D</span>
          </div>

          <!-- 删除文件 -->
          <div class="ctx-item danger" @click="act('deleteFile')">
            <el-icon :size="16" color="#F56C6C"><DeleteFilled /></el-icon>
            <span class="ctx-label">删除文件(T)</span>
            <span class="ctx-shortcut danger-text">T</span>
          </div>

          <div class="ctx-divider" />

          <!-- 标记为不需要同步（扫描新增将跳过） -->
          <div class="ctx-item" @click="act('toggleHideSync')">
            <el-icon :size="16"><CircleClose /></el-icon>
            <span class="ctx-label">{{ hideSync ? '取消「不需要同步」标记' : '标记为不需要同步' }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, nextTick, onMounted, onBeforeUnmount } from 'vue';
import {
  Refresh, RefreshRight, Edit, SetUp, List, PriceTag,
  FolderOpened, Folder, Picture, Link, CopyDocument,
  Delete, WarningFilled, DeleteFilled,
  Document, DocumentCopy,
  CircleClose,
  VideoCamera, Camera, Film, InfoFilled, Coin, Scissor,
  VideoPlay, Monitor,
  ChatDotSquare,
} from '@element-plus/icons-vue';

const visible = ref(false);
const pos = ref({ x: 0, y: 0 });
const menuRef = ref<HTMLElement | null>(null);
const showOpenLocSub = ref(false);
const showAdvSyncSub = ref(false);
const showExtSub = ref(false);
const showFfSub = ref(false);

/* ---------- 二级子菜单：智能定位，避免窗口边缘溢出 ---------- */
type SubKey = 'advSync' | 'ext' | 'ff' | 'openLoc';
const subShowMap = {
  advSync: showAdvSyncSub,
  ext: showExtSub,
  ff: showFfSub,
  openLoc: showOpenLocSub,
};
/** 每个子菜单的最终坐标（position: fixed，相对视口） */
const subPos = ref<Partial<Record<SubKey, { x: number; y: number }>>>({});

function subStyle(key: SubKey): Record<string, string> {
  const p = subPos.value[key];
  return p ? { left: p.x + 'px', top: p.y + 'px' } : {};
}

/**
 * 根据视口边界重新计算子菜单坐标：
 *  - 水平：默认贴父项右侧；右侧空间不足则翻到左侧；仍不足则夹在视口内
 *  - 垂直：默认与父项顶部对齐；底部空间不足则上移，并夹在视口内
 */
function placeSub(key: SubKey, trigger: HTMLElement, sub: HTMLElement): void {
  const r = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const sw = sub.offsetWidth || 200;
  const sh = sub.offsetHeight || 120;
  let x = r.right + 2;
  if (x + sw > vw - 8) x = r.left - sw - 2;
  if (x < 8) x = Math.max(8, vw - sw - 8);
  let y = r.top - 6;
  if (y + sh > vh - 8) y = vh - sh - 8;
  if (y < 8) y = 8;
  subPos.value[key] = { x, y };
}

/** 悬浮展开子菜单：先给首帧占位坐标，渲染后按实际尺寸精确定位 */
async function onSubEnter(key: SubKey, e: MouseEvent): Promise<void> {
  const trigger = e.currentTarget as HTMLElement | null;
  if (!trigger) return;
  const r = trigger.getBoundingClientRect();
  subPos.value[key] = { x: r.right + 2, y: r.top - 6 };
  subShowMap[key].value = true;
  await nextTick();
  const sub = trigger.querySelector('.ctx-submenu') as HTMLElement | null;
  if (sub) placeSub(key, trigger, sub);
}

function onSubLeave(key: SubKey): void {
  subShowMap[key].value = false;
}

/** 当前影片是否已标记为「不需要同步」（决定菜单项文案） */
const props = withDefaults(defineProps<{ hideSync?: boolean }>(), { hideSync: false });

const emit = defineEmits<{
  /** 播放（按设置走内置/外部） */
  play: [];
  /** 强制用外部播放器打开（内置播放器的降级通路） */
  playExternal: [];
  sync: [];
  advSync: [opts: { downloadPreview: boolean; force?: boolean }];
  edit: [];
  addToList: [];
  tagManage: [];
  openLocation: [type: string];
  openWeb: [];
  copyFile: [];
  clearInfo: [];
  deleteInfo: [];
  deleteFile: [];
  toggleHideSync: [];
  extNfo: [];
  extCopyPath: [];
  extOpenLocation: [];
  extCompress: [];
  ffCompress: [];
  ffTrim: [];
  ffScreenshot: [];
  ffGif: [];
  ffMediaInfo: [];
  /** 离线生成中文字幕 */
  subtitle: [];
  close: [];
}>();

function open(x: number, y: number): void {
  pos.value = { x, y };
  visible.value = true;
  showOpenLocSub.value = false;
  showAdvSyncSub.value = false;
  showExtSub.value = false;
  showFfSub.value = false;
  // 确保菜单不超出视口
  nextTick(() => {
    if (!menuRef.value) return;
    const rect = menuRef.value.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.right > vw) pos.value.x = Math.max(0, vw - rect.width - 8);
    if (rect.bottom > vh) pos.value.y = Math.max(0, vh - rect.height - 8);
  });
}

function close(): void {
  visible.value = false;
  showOpenLocSub.value = false;
  showAdvSyncSub.value = false;
  showExtSub.value = false;
  showFfSub.value = false;
  emit('close');
}

/** 执行菜单项动作后立即关闭菜单（避免点击后菜单仍停留） */
function act(name: string, payload?: any): void {
  if (payload !== undefined) emit(name as any, payload);
  else emit(name as any);
  close();
}

// 键盘快捷键
function onKeydown(e: KeyboardEvent): void {
  if (!visible.value) return;
  const key = e.key.toLowerCase();
  switch (key) {
    case 'escape': close(); break;
    case 'p': emit('play'); close(); break;
    case 's': emit('sync'); close(); break;
    case 'u': emit('edit'); close(); break;
    case 'w': emit('openWeb'); close(); break;
    case 'x': emit('addToList'); close(); break;
    case 'y': emit('tagManage'); close(); break;
    case 'c': emit('copyFile'); close(); break;
    case 'd': emit('deleteInfo'); close(); break;
    case 't': emit('deleteFile'); close(); break;
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
});

defineExpose({ open, close });
</script>

<style scoped>
.ctx-overlay {
  position: fixed;
  inset: 0;
  z-index: 99999;
}
.ctx-menu {
  position: fixed;
  min-width: 220px;
  max-width: 280px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #ebeef5);
  border-radius: 8px;
  padding: 6px 0;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.18), 0 2px 8px rgba(0, 0, 0, 0.08);
  z-index: 100000;
  user-select: none;
}
.ctx-item {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-4);
  font-size: var(--fs-base);
  color: var(--window-fg, #333);
  cursor: pointer;
  position: relative;
  transition: background 0.12s;
}
.ctx-item:hover {
  background: var(--sidebar-hover-bg, #ebeef5);
}
.ctx-item.danger:hover {
  background: rgba(245, 108, 108, 0.1);
}
.ctx-item.danger .ctx-label {
  color: var(--el-color-danger, #f56c6c);
}
.ctx-label {
  flex: 1;
  white-space: nowrap;
}
.ctx-shortcut {
  font-size: var(--fs-xs);
  color: var(--window-muted-fg, #909399);
  min-width: 16px;
  text-align: right;
}
.ctx-shortcut.danger-text {
  color: var(--el-color-danger, #f56c6c);
}
.ctx-arrow {
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg, #909399);
}
.ctx-divider {
  height: 1px;
  margin: 4px 12px;
  background: var(--divider-color, #ebeef5);
}
.ctx-submenu {
  /* 定位由 JS 计算并写入 left/top（见 placeSub）：
     窗口右/下边缘时自动翻转到左侧或上移，避免二级菜单被裁掉 */
  position: fixed;
  min-width: 160px;
  max-width: 260px;
  background: var(--card-bg, #fff);
  border: 1px solid var(--divider-color, #ebeef5);
  border-radius: 8px;
  padding: 6px 0;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.15);
  z-index: 100001;
}
.ctx-fade-enter-active,
.ctx-fade-leave-active {
  transition: opacity 0.15s ease;
}
.ctx-fade-enter-from,
.ctx-fade-leave-to {
  opacity: 0;
}
</style>
