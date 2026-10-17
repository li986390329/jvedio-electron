<!--
  分类浏览 LabelBrowser（我的标签 / 类型 / 系列 / 工作室 / 导演 / 发行商）
  —— 侧栏「自动分类」四项与「我的标签」共用这一个页面

  设计立场：这一页的本质是「看分布」，不是「看列表」。
  所以放弃"一堆同样大小的卡片"，改成一份**带数据条的排行索引**：

  · 行 = 一条横向刻度：名字后面那条按最大值归一化的色带就是它的量级，
    扫一眼就能比出差别，不必逐行读数字；数字只作为精确值留在右端。
  · 头部用「数字领衔」而不是「标题领衔」：先给出「多少个 / 覆盖多少部 /
    头部集中度」，再进入列表。量级信息应该在读第一行之前就拿到。
  · 前三名（按数量排且未搜索时）做领衔行：更高的行高、更大的字号、序号染色。
    一旦搜索或改成按名称排就退回均质行 —— 过滤后的子集里排第一不代表整体第一。
  · 长尾开关「只看多部」：类型/系列动辄上百个只出现一次的值，默认全列出来
    等于把有效信息淹掉；关掉后底部给出可回溯的说明，不让用户以为数据少了。
-->
<template>
  <!-- --accent 挂在页面根上：搜索框聚焦态、工具 chip、数据条都要用它。
       只挂在徽标上时那些元素拿不到变量，var() 解析失败 → 整条声明失效。 -->
  <div
    ref="rootEl"
    class="lb-root"
    :style="{ '--accent': accent }"
    @keydown="onKeydown">
    <!-- ===== 头部：徽标 + 工具条 / 数字领衔 ===== -->
    <header class="lb-head">
      <div class="lb-head-top">
        <span class="lb-eyebrow">
          <el-icon :size="13"><component :is="iconComp" /></el-icon>
          <span>{{ classifyLabel }}</span>
        </span>

        <div class="lb-tools">
          <div class="lb-search">
            <el-icon class="lb-search-ico" :size="14"><Search /></el-icon>
            <input
              v-model="kw"
              class="lb-search-in"
              type="text"
              :placeholder="`搜索${classifyLabel}…`"
              spellcheck="false"
              @keydown.esc="kw = ''" />
            <button v-if="kw" class="lb-search-clear" title="清空搜索" @click="kw = ''">
              <el-icon :size="11"><Close /></el-icon>
            </button>
          </div>

          <div class="lb-seg" role="group" :aria-label="`${classifyLabel}排序`">
            <button
              class="lb-seg-btn"
              :class="{ on: sort === 'count' }"
              @click="sort = 'count'">按数量</button>
            <button
              class="lb-seg-btn"
              :class="{ on: sort === 'name' }"
              @click="sort = 'name'">按名称</button>
          </div>

          <button
            class="lb-chip"
            :class="{ on: onlyMulti }"
            :title="`隐藏只出现一次的${classifyLabel}`"
            @click="onlyMulti = !onlyMulti">
            只看多部
          </button>
        </div>
      </div>

      <!-- 数字领衔：量级先于列表 -->
      <p class="lb-statline">
        <template v-if="list.length">
          <span class="lb-stat-n ds-num">{{ fmt(list.length) }}</span>
          <span class="lb-stat-u">个{{ classifyLabel }}</span>
          <span class="lb-sep" />
          <span>覆盖 <b class="ds-num">{{ fmt(totalVideos) }}</b> 部影片</span>
          <template v-if="topShare > 0">
            <span class="lb-sep" />
            <span>前三占 <b class="ds-num">{{ topShare }}%</b></span>
          </template>
        </template>
        <template v-else-if="loadError">读取失败，可点击下方重试</template>
        <template v-else>正在读取{{ classifyLabel }}…</template>
      </p>

      <!-- 分布指纹：前 8 名各占一段 + 一截「其余」。
           一句「前三占 42%」说得清集中度，但看不出形状 —— 头部是一家独大
           还是三足鼎立、长尾是陡降还是平铺，只有画出来才一眼可见。
           这是版式元素而非图表：6px 高、无坐标轴、无数字，只做整体印象。 -->
      <div
        v-if="fingerprint.length"
        class="lb-fp"
        role="img"
        :aria-label="fpLabel">
        <i
          v-for="(s, i) in fingerprint"
          :key="i"
          :class="{ 'is-rest': s.rest }"
          :style="{ flexGrow: s.w, '--d': i }" />
      </div>
    </header>

    <!-- ===== 主体 ===== -->
    <div class="lb-scroll">
      <!-- 骨架：与真实行同高、同节奏，数据到达时不跳版 -->
      <div v-if="loading && !list.length" class="lb-list" aria-busy="true">
        <div v-for="n in 10" :key="'sk' + n" class="lb-row is-skeleton">
          <span class="lb-rank ds-num">{{ String(n).padStart(2, '0') }}</span>
          <span class="sk-name ds-skeleton" />
          <span class="sk-num ds-skeleton" />
        </div>
      </div>

      <!-- 搜索无命中：必须说清「是没搜到」，否则会被读成「这个分类是空的」 -->
      <div v-else-if="list.length && !filtered.length" class="lb-state">
        <el-icon :size="24"><Search /></el-icon>
        <p>没有匹配「{{ kw }}」的{{ classifyLabel }}</p>
        <button class="lb-state-act" @click="kw = ''">清空搜索</button>
      </div>

      <!-- 接口失败：绝不能和「暂无数据」混在一起 —— 那会让一次 IPC 报错
           被读成「这个分类是空的 / 页面白了」，用户无从排查 -->
      <div v-else-if="loadError" class="lb-state">
        <el-icon :size="24" class="lb-err-ico"><WarningFilled /></el-icon>
        <p>{{ classifyLabel }}读取失败：{{ loadError }}</p>
        <button class="lb-state-act" @click="load">重试</button>
      </div>

      <!-- 空分类 -->
      <div v-else-if="!list.length" class="lb-state">
        <el-icon :size="24"><component :is="iconComp" /></el-icon>
        <p>{{ emptyTip }}</p>
      </div>

      <div v-else class="lb-list">
        <button
          v-for="(c, i) in filtered"
          :key="c.name"
          class="lb-row"
          :class="{ 'is-top': isTop(i), 'ds-enter': i < STAGGER_LIMIT }"
          :style="{ '--i': i % 12, '--pct': String(pctOf(c.count) / 100) }"
          :title="`查看「${c.name}」的 ${c.count} 部影片`"
          @click="$emit('select', classify, c.name)">
          <!-- 数据条：整行铺底的低透明度色带，长度即量级 -->
          <span class="lb-bar" aria-hidden="true"><i /></span>

          <span class="lb-rank ds-num">{{ String(i + 1).padStart(2, '0') }}</span>
          <!-- 命中片段单独染色：搜「黑丝」时眼睛直接落在那一小段上，
               而不是先找到行、再从左到右读完整个名字才知道为什么它被留下 -->
          <span class="lb-name text-ellipsis"><template
            v-for="(p, pi) in partsOf(c.name)"
            :key="pi"><mark v-if="p.hit" class="lb-hit">{{ p.t }}</mark><template v-else>{{ p.t }}</template></template></span>
          <span class="lb-num ds-num">{{ c.count }}</span>
          <span class="lb-go" aria-hidden="true">
            <el-icon :size="13"><ArrowRight /></el-icon>
          </span>
        </button>

        <!-- 被长尾开关挡掉的量：可回溯，避免「数据少了」的错觉 -->
        <p v-if="onlyMulti && hiddenTail > 0" class="lb-tail">
          已隐藏 {{ hiddenTail }} 个只出现一次的{{ classifyLabel }}
          <button class="lb-link" @click="onlyMulti = false">显示全部</button>
        </p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  Search, Close, ArrowRight, WarningFilled,
  CollectionTag, Tickets, Link, OfficeBuilding, EditPen, Shop,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';

type ClassifyKey = 'Label' | 'Genre' | 'Series' | 'Studio' | 'Director' | 'Publisher';

const props = withDefaults(defineProps<{
  classify: ClassifyKey;
  dbId: number;
}>(), { classify: 'Label' });
defineEmits<{ select: [classify: string, value: string] }>();

const kw = ref('');
const sort = ref<'count' | 'name'>('count');
/** 长尾过滤：只出现一次的值会淹没有效信息，给开关而不是替用户决定 */
const onlyMulti = ref(false);
const list = ref<{ name: string; count: number }[]>([]);
const loading = ref(false);
/** 聚合接口失败的原因。失败 ≠ 没有数据，必须分开说，否则会被读成「页面白了」 */
const loadError = ref('');

/**
 * 每个分类一个色相 —— 同一时刻页面只呈现一种分类，色相就是这一页的身份色，
 * 只用来染徽标、序号、数据条与悬停态，不铺大面积（铺开整页就花掉了）。
 */
const META: Record<string, { label: string; accent: string; icon: any }> = {
  Label:     { label: '我的标签', accent: '#0EA5A5', icon: CollectionTag },
  Genre:     { label: '类型',     accent: '#6366F1', icon: Tickets },
  Series:    { label: '系列',     accent: '#8B5CF6', icon: Link },
  Studio:    { label: '工作室',   accent: '#F59E0B', icon: OfficeBuilding },
  Director:  { label: '导演',     accent: '#EC4899', icon: EditPen },
  Publisher: { label: '发行商',   accent: '#22C55E', icon: Shop },
};
const meta = computed(() => META[props.classify] || META.Label);
const classifyLabel = computed(() => meta.value.label);
const accent = computed(() => meta.value.accent);
const iconComp = computed<any>(() => meta.value.icon);

const emptyTip = computed(() => props.classify === 'Label'
  ? '还没有任何标签，可在影片右键「标签管理」里添加'
  : `暂无${classifyLabel.value}数据，刮削影片后自动生成`);

const { api, hasApi } = useApi();

/**
 * 载入分类聚合。
 * 【坑】Vue 在不同 GeoLabel Tab 之间复用同一组件实例，onMounted 只触发一次，
 *      所以必须同时监听 classify / dbId —— 只靠 onMounted 会永远停在首个分类。
 */
async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    if (hasApi && api?.video?.classify) {
      const resp: any = await api.video.classify({ dbId: props.dbId, classify: props.classify });
      // 信封统一为 { ok, data }：ok=false 是「接口失败」，要与「确实没数据」区分开
      if (resp && resp.ok === false) {
        loadError.value = String(resp?.error || '未知错误');
        list.value = [];
      } else {
        const arr = resp?.data ?? (Array.isArray(resp) ? resp : null);
        list.value = Array.isArray(arr) ? (arr as { name: string; count: number }[]) : [];
      }
    } else {
      loadError.value = '当前运行环境不可用（无 IPC）';
      list.value = [];
    }
  } catch (e: any) {
    loadError.value = e?.message || String(e);
    list.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => void load());
watch(() => [props.classify, props.dbId], () => { kw.value = ''; void load(); });

const maxCount = computed(() => Math.max(1, ...list.value.map(c => c.count)));
/** 覆盖部次（各项之和，非去重影片数） */
const totalVideos = computed(() => list.value.reduce((s, c) => s + c.count, 0));

const sorted = computed(() => {
  const arr = [...list.value];
  if (sort.value === 'count') arr.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
  else arr.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return arr;
});

const filtered = computed(() => {
  const k = kw.value.trim().toLowerCase();
  let arr = sorted.value;
  if (k) arr = arr.filter(c => c.name.toLowerCase().includes(k));
  if (onlyMulti.value) arr = arr.filter(c => c.count > 1);
  return arr;
});

/** 被长尾开关挡掉的数量（按当前搜索结果计，说明才对得上） */
const hiddenTail = computed(() => {
  const k = kw.value.trim().toLowerCase();
  let arr = sorted.value;
  if (k) arr = arr.filter(c => c.name.toLowerCase().includes(k));
  return arr.filter(c => c.count <= 1).length;
});

/**
 * 领衔行只在「按数量排 + 未搜索」时成立：
 * 过滤后的子集里排第 1 不代表在整体里排第 1，硬留名次是错误暗示。
 */
const topCount = computed(() => (sort.value === 'count' && !kw.value.trim() ? 3 : 0));
function isTop(i: number): boolean { return i < topCount.value; }

/** 头部集中度：前三项之和占比（读「这个分类有多集中」） */
const topShare = computed(() => {
  if (!totalVideos.value || sorted.value.length < 4) return 0;
  const head = sorted.value.slice(0, 3).reduce((s, c) => s + c.count, 0);
  return Math.round((head / totalVideos.value) * 100);
});

/**
 * 分布指纹：前 8 名各一段（flex-grow 按部数配比）+ 末尾一截「其余」。
 * 段宽直接由 count 驱动，所以「陡降」和「平铺」在形状上天然不同，
 * 不需要读数字就能判断这个分类是不是被少数几个值统治。
 */
const fingerprint = computed(() => {
  const total = totalVideos.value;
  if (!total || sorted.value.length < 4) return [];
  const top = sorted.value.slice(0, 8);
  const head = top.reduce((s, c) => s + c.count, 0);
  const rest = Math.max(0, total - head);
  const seg = top.map(c => ({ w: c.count, rest: false, name: c.name }));
  // 「其余」这一截是关键：没有它就只剩头部 8 段，看起来永远像均匀分布
  if (rest > 0) {
    seg.push({ w: rest, rest: true, name: `其余 ${sorted.value.length - top.length} 个` });
  }
  return seg;
});

const fpLabel = computed(() => {
  if (!fingerprint.value.length) return '';
  const top3 = sorted.value.slice(0, 3).map(c => `${c.name} ${c.count} 部`).join('、');
  return `${classifyLabel.value}分布，前三：${top3}，前三合计占 ${topShare.value}%`;
});

/**
 * 错峰入场只给前 N 行：类型/系列动辄几百项，全部挂入场动画等于一次
 * 唤醒几百个合成层；而且序号超过 12 后 delay 已经封顶，再往后毫无收益。
 */
const STAGGER_LIMIT = 40;

/** 占比（相对本分类最大值，驱动数据条长度） */
function pctOf(n: number): number {
  if (!maxCount.value || !n) return 0;
  return Math.max(2, Math.round((n / maxCount.value) * 100));
}
function fmt(n: number): string {
  return Number(n || 0).toLocaleString('zh-CN');
}

/**
 * 把名字按搜索词切成「前 / 命中 / 后」三段，供模板给命中段单独上色。
 * 只切第一处命中：这类列表里一个名字通常只含一次关键词，切全部反而碎。
 */
function partsOf(name: string): { t: string; hit: boolean }[] {
  const k = kw.value.trim();
  if (!k) return [{ t: name, hit: false }];
  const i = name.toLowerCase().indexOf(k.toLowerCase());
  if (i < 0) return [{ t: name, hit: false }];
  return [
    { t: name.slice(0, i), hit: false },
    { t: name.slice(i, i + k.length), hit: true },
    { t: name.slice(i + k.length), hit: false },
  ];
}

const rootEl = ref<HTMLElement | null>(null);

/**
 * ↑↓ 在结果间移动焦点。
 * 【为什么需要】这一页动辄上百个可聚焦行，只靠 Tab 从头走到尾几乎不可用；
 * 而且焦点默认在搜索框，搜完想看第一项得先 Tab 一次。
 * 焦点落在搜索框时按 ↓ 直接进第一行；在行上时正常上下移动。
 */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = Array.from(
    rootEl.value?.querySelectorAll<HTMLElement>('.lb-row:not(.is-skeleton)') || [],
  );
  if (!rows.length) return;
  const cur = rows.indexOf(document.activeElement as HTMLElement);
  if (e.key === 'ArrowDown') {
    if (cur >= rows.length - 1) return;
    e.preventDefault();
    rows[cur + 1]?.focus();
  } else {
    // 已在第一行（或焦点还在输入框）时不再往上，让 ↑ 回到搜索框的自然行为保留
    if (cur <= 0) return;
    e.preventDefault();
    rows[cur - 1]?.focus();
  }
}
</script>

<style scoped>
.lb-root {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  /* 【坑】容器必须建在最外层：曾经建在 .lb-list 上，而 .lb-head 是它的
     兄弟（同在 .lb-root 下）—— @container lb 里的 .lb-head 规则一条都
     不生效，窄侧栏下头部永远是宽屏排版。侧栏可拖（140~500），
     真实可用宽与视口无关，这里只能靠容器查询，不能用 @media。 */
  container: lb / inline-size;
}

/* ---------- 头部 ---------- */
.lb-head {
  flex-shrink: 0;
  padding: var(--sp-4) var(--sp-5) var(--sp-3);
  border-bottom: 1px solid var(--divider-color);
}
.lb-head-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
  flex-wrap: wrap;
}
.lb-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 3px var(--sp-3) 3px var(--sp-2);
  border-radius: var(--r-full);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 11%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent);
}

/* 数字领衔：量级信息放在最容易被看到的位置 */
.lb-statline {
  margin: var(--sp-3) 0 0;
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
  flex-wrap: wrap;
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
}
.lb-stat-n {
  font-size: var(--fs-3xl);
  font-weight: var(--fw-extrabold);
  line-height: 1;
  letter-spacing: var(--ls-tight);
  color: var(--window-fg);
}
.lb-stat-u {
  font-size: var(--fs-md);
  font-weight: var(--fw-medium);
  color: var(--window-sub-fg, var(--window-fg));
}
.lb-statline b {
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
}
.lb-sep {
  width: 1px;
  height: 11px;
  align-self: center;
  background: var(--divider-color);
  margin: 0 var(--sp-1);
}

/* 搜索命中片段：<mark> 默认是荧光黄底，必须整条覆盖成强调色的淡底，
   否则在深色界面上会出现一块与整页色彩毫无关系的亮黄 */
.lb-hit {
  background: color-mix(in srgb, var(--accent) 30%, transparent);
  color: var(--window-fg);
  border-radius: 2px;
  padding: 0 1px;
  font-weight: var(--fw-semibold);
}

/* ---------- 分布指纹 ---------- */
.lb-fp {
  display: flex;
  gap: 1px;
  height: 6px;
  margin-top: var(--sp-3);
  border-radius: var(--r-full);
  overflow: hidden;
}
.lb-fp i {
  /* 宽度完全由 flex-grow（= 部数）决定，基础宽度归零；
     min-width 保证「只有 1 部」的长尾段也留下一条可见的缝，不会消失 */
  flex-basis: 0;
  flex-shrink: 1;
  min-width: 3px;
  /* 名次越靠后越淡：一眼看得出头部在哪，不必读数字 */
  opacity: calc(1 - var(--d, 0) * 0.085);
  background: var(--accent);
  transition: opacity var(--dur-slow) var(--ease-standard);
}
/* 「其余」用中性色：它的职责是「衬托头部」，染色会跟头部抢注意力 */
.lb-fp i.is-rest {
  opacity: 1;
  background: color-mix(in srgb, var(--window-fg) 12%, transparent);
}

/* ---------- 工具条 ---------- */
.lb-tools {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
/* 自绘输入框：这里的输入只做一件事（过滤），不需要 EP 的尺寸/状态体系，
   自绘才能把它压到和分段控件同一条基线上 */
.lb-search {
  position: relative;
  display: flex;
  align-items: center;
  width: 208px;
  height: 30px;
  padding: 0 var(--sp-2) 0 var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--window-bg);
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    box-shadow var(--dur-fast) var(--ease-standard);
}
.lb-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent);
}
.lb-search-ico { color: var(--window-muted-fg); flex-shrink: 0; }
.lb-search-in {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--window-fg);
  font-size: var(--fs-base);
  font-family: inherit;
  padding: 0 var(--sp-2);
}
.lb-search-in::placeholder { color: var(--window-muted-fg); }
.lb-search-clear {
  flex-shrink: 0;
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: var(--r-full);
  background: transparent; color: var(--window-muted-fg);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
.lb-search-clear:hover { background: var(--sidebar-hover-bg); color: var(--window-fg); }

.lb-seg {
  display: flex;
  padding: 2px;
  border-radius: var(--r-md);
  background: var(--chip-default-bg);
  border: 1px solid var(--divider-color);
}
.lb-seg-btn {
  border: none;
  background: transparent;
  padding: 4px var(--sp-3);
  border-radius: var(--r-sm);
  font-size: var(--fs-sm);
  font-family: inherit;
  color: var(--window-muted-fg);
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.lb-seg-btn:hover { color: var(--window-fg); }
/* 亮色下只有文字变深，鼠标划过一排分段按钮读不出停在哪一个上 */
/* 用两条互斥规则而不是 `:not(.on)`：scoped 编译会把 :not() 里的选择器也
   改写、导致命中失败（实测 el.matches(':hover') 为真但背景纹丝不动）。 */
html:not(.dark) .lb-seg-btn:hover { background: var(--sidebar-hover-bg); }
html:not(.dark) .lb-seg-btn.on:hover { background: var(--el-color-primary-light-8); }
.lb-seg-btn.on {
  background: var(--window-bg);
  color: var(--window-fg);
  font-weight: var(--fw-medium);
  box-shadow: var(--elev-1);
}
/* 【亮色下选中段"没有背景色"】
   选中段的做法是「用内容区的白从托盘里浮起来」—— 亮色下这层白就是 #FFFFFF，
   而托盘 --chip-default-bg 是 #f1f2f4，两者对比只有 1.117:1，再配上极淡的
   elev-1 投影，观感就是三段按钮都一样、"当前按的是哪个"读不出来（用户反馈
   「自动分类下每个 tab 条目丢失背景色」）。暗色下 --window-bg 是 #1E1E1E
   压 #34343a 托盘 = 2.4:1，一眼就分得出来。

   亮色改用「主色浅底 + 主色描边 + 主色字」来表达选中：肉眼两色之间有明确
   色相差（蓝 vs 灰），比继续压明度差更稳 —— 因为托盘本身要留够亮度给
   hover（#E3E8EF）用，托盘再深就没法放下三层关系了。暗色保持现状不动。 */
html:not(.dark) .lb-seg-btn.on {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  box-shadow: var(--elev-1), inset 0 0 0 1px var(--el-color-primary-light-5);
}
.lb-chip {
  height: 30px;
  padding: 0 var(--sp-3);
  border-radius: var(--r-md);
  border: 1px solid var(--divider-color);
  background: transparent;
  color: var(--window-muted-fg);
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition:
    color var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard),
    background var(--dur-fast) var(--ease-standard);
}
.lb-chip:hover { color: var(--window-fg); border-color: var(--accent); }
.lb-chip.on {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

/* ---------- 主体 ---------- */
.lb-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}
.lb-list {
  /* 容器建在 .lb-root 上（见上），这里不再重复声明 ——
     重复声明会让 .lb-list 变成自己的容器，写在里面的 @container 命中的是
     列表自己而不是整页宽度，头部与列表的断点就又对不上了。 */
  padding: var(--sp-2) var(--sp-5) var(--sp-8);
}

/* 行：一条横向刻度。数据条铺在行底，长度即量级 */
.lb-row {
  position: relative;
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) auto 18px;
  align-items: center;
  gap: var(--sp-3);
  width: 100%;
  min-height: 42px;
  padding: var(--sp-2) var(--sp-3);
  border: none;
  border-radius: var(--r-md);
  background: transparent;
  color: var(--window-fg);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition: background var(--dur-fast) var(--ease-standard);
}
.lb-row + .lb-row { margin-top: 1px; }
.lb-row:hover { background: var(--sidebar-hover-bg); }

/* 数据条：整行铺底的低透明度色带。
   用内层 i 的 scaleX 驱动长度（--pct 是 0~1 的无单位数，百分比在 calc 里不能做除法），
   只动 transform，排序切换时不触发布局。 */
.lb-bar {
  position: absolute;
  inset: 0;
  pointer-events: none;
  border-radius: inherit;
  overflow: hidden;
  z-index: 0;
}
.lb-bar i {
  display: block;
  height: 100%;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(var(--pct, 0));
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  transition:
    transform var(--dur-slow) var(--ease-decelerate),
    background var(--dur-fast) var(--ease-standard);
}
.lb-row:hover .lb-bar i { background: color-mix(in srgb, var(--accent) 17%, transparent); }
/* 【亮色下条目背景几乎不可见 —— 用户实测反馈】
   9%/17% 的语义色压在白底上等于没有（用户圈出的「单体作品」那条就是它）。
   亮色下整体加深一档：常态 22%、悬停 34% —— 数据条的量级一眼可读；
   暗色保持上面两条原样（深底上 9% 的亮度差本来就清楚）。 */
html:not(.dark) .lb-bar i { background: color-mix(in srgb, var(--accent) 22%, transparent); }
html:not(.dark) .lb-row:hover .lb-bar i { background: color-mix(in srgb, var(--accent) 34%, transparent); }
/* is-top（前三名）有特异性更高的专属规则（暗色 14%/22%），必须同步加深——
   否则用户最常看的头部行反而是最淡的（实测 top1 仍只有 14%） */
html:not(.dark) .lb-row.is-top .lb-bar i { background: color-mix(in srgb, var(--accent) 26%, transparent); }
html:not(.dark) .lb-row.is-top:hover .lb-bar i { background: color-mix(in srgb, var(--accent) 38%, transparent); }
/* 内容压在色带之上 */
.lb-rank, .lb-name, .lb-num, .lb-go { position: relative; z-index: 1; }

.lb-rank {
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  color: var(--window-muted-fg);
  letter-spacing: var(--ls-wide);
}
.lb-name {
  font-size: var(--fs-md);
  font-weight: var(--fw-medium);
  letter-spacing: var(--ls-snug);
  line-height: var(--lh-snug);
  min-width: 0;
  transition: transform var(--dur-base) var(--ease-smooth);
}
.lb-row:hover .lb-name { transform: translateX(3px); }
.lb-num {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--accent);
  padding: 1px var(--sp-2);
  border-radius: var(--r-full);
  background: color-mix(in srgb, var(--accent) 11%, transparent);
}
/* 悬停才浮出的「进入」箭头：绝对定位（常态不占位），避免行宽跳动 */
.lb-go {
  display: flex;
  justify-content: flex-end;
  color: var(--accent);
  opacity: 0;
  transform: translateX(-4px);
  transition:
    opacity var(--dur-fast) var(--ease-decelerate),
    transform var(--dur-base) var(--ease-spring);
}
.lb-row:hover .lb-go,
.lb-row:focus-visible .lb-go { opacity: 1; transform: none; }

/* 领衔行：更高的行高 + 更大的字号 + 序号染色，形成头部重心 */
.lb-row.is-top {
  min-height: 54px;
  padding: var(--sp-3);
  margin-top: var(--sp-1);
}
.lb-row.is-top .lb-rank {
  font-size: var(--fs-md);
  color: var(--accent);
}
.lb-row.is-top .lb-name {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
}
.lb-row.is-top .lb-bar i { background: color-mix(in srgb, var(--accent) 14%, transparent); }
.lb-row.is-top:hover .lb-bar i { background: color-mix(in srgb, var(--accent) 22%, transparent); }

/* 骨架 */
.lb-row.is-skeleton { pointer-events: none; }
.sk-name { height: 12px; border-radius: var(--r-xs); }
.sk-num { height: 12px; width: 40px; border-radius: var(--r-xs); justify-self: end; }

/* 空态 / 无命中 */
.lb-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-16) var(--sp-6);
  color: var(--window-muted-fg);
  font-size: var(--fs-base);
  text-align: center;
}
.lb-state p { margin: 0; }
/* 失败态用警示色：与「暂无数据」的中性灰在视觉上就区分开 */
.lb-err-ico { color: var(--fg-danger); }
.lb-state-act {
  margin-top: var(--sp-1);
  padding: var(--sp-1) var(--sp-4);
  border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: transparent;
  color: var(--window-sub-fg, var(--window-fg));
  font-size: var(--fs-sm);
  font-family: inherit;
  cursor: pointer;
  transition:
    border-color var(--dur-fast) var(--ease-standard),
    color var(--dur-fast) var(--ease-standard);
}
.lb-state-act:hover { border-color: var(--accent); color: var(--accent); }

/* 长尾说明 */
.lb-tail {
  margin: var(--sp-4) 0 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.lb-link {
  border: none;
  background: transparent;
  padding: 0 0 0 var(--sp-2);
  color: var(--accent);
  font-size: var(--fs-xs);
  font-family: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* ---------- 响应式（容器查询） ---------- */
@container lb (max-width: 640px) {
  .lb-list { padding: var(--sp-2) var(--sp-4) var(--sp-8); }
  .lb-head { padding: var(--sp-3) var(--sp-4) var(--sp-3); }
  .lb-stat-n { font-size: var(--fs-2xl); }
  /* 侧栏拖窄后，眼睛图标与工具条挤在一行会各自被压扁：
     让工具条整条换行占满，搜索框从固定 208px 改成可伸缩 */
  .lb-head-top { gap: var(--sp-3); }
  .lb-tools { flex: 1 1 100%; }
  .lb-search { width: auto; flex: 1 1 132px; min-width: 116px; }
}
@container lb (max-width: 480px) {
  /* 窄到放不下「序号 + 箭头」两列时，先舍弃箭头（它只是悬停反馈，不是信息） */
  .lb-row { grid-template-columns: 26px minmax(0, 1fr) auto; gap: var(--sp-2); }
  .lb-go { display: none; }
  /* 分段控件与「只看多部」在这一档同时保留会挤出第二行，
     取舍：排序是高频操作、「只看多部」一次设定后基本不再动 */
  .lb-head-top { gap: var(--sp-2); }
  .lb-chip { padding: 0 var(--sp-2); }
}
</style>
