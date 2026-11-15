/* ============================================================
   VideoStore - 对应 VieModel_VideoList
   02-主界面重构.md §B11
   ============================================================ */
import { defineStore } from 'pinia';
import { reactive, ref, computed } from 'vue';
import type { Video, VideoListQuery } from '@/types/video';
import type { SearchFieldKey, SortFieldKey, ShowImageMode, VideoItemDetail, VideoFilterState } from '@/types';
import { SEARCH_FIELDS } from '@/types';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { ElMessage } from 'element-plus';
import { useDatabaseStore } from './database.store';
import { VideoUtils } from '@/utils/video.utils';

export interface SearchHistoryItem {
  text: string;
  field: SearchFieldKey;
  time: number;
}

export const useVideoStore = defineStore('video', () => {
  const { api, hasApi } = useApi();
  const dbStore = useDatabaseStore();

  /* ---------- state (对齐 VieModel_VideoList) ---------- */
  const videoList = ref<Video[]>([]);
  const totalCount = ref(0);
  /**
   * 当前页影片的播放进度（path → 真实进度），由内置播放器写入、列表加载后批量拉取。
   * 两个用途共用一个 map：画续播进度条，以及判定卡片「已看 / 未看」角标。
   * 因此**不能只留可续播的记录**：已看完（Finished）或只看了几秒也算播放过。
   */
  const playbackProgress = ref<Record<string, {
    PositionSec: number; DurationSec: number; Finished: boolean;
  }>>({});

  // 当前选中条目 ID（卡片选中/播放）
  const currentId = ref<number>(0);

  // 分页
  const currentPage = ref(1);
  const pageSize = ref(48); // 默认 48（对齐 Element Plus pageSizes: [24,48,...]）

  // UI 显示
  const globalImageWidth = ref(300); // VideoConfig.GlobalImageWidth (150-800)
  const showImageMode = ref<ShowImageMode>(1); // 1海报 2缩略 3表格 4GIF
  const editMode = ref(false);

  // 排序（旧 API，与 filters.sort/asc 互相映射；初始值必须与 filters.sort 一致，
  // 否则 buildQuery() 同步前的第一帧会按旧值取数）
  const sortField = ref<SortFieldKey>('random');
  const sortDescending = ref(true);

  // 筛选/UI
  const showFilter = ref(true);
  const showActorGrid = ref(false);
  const favoriteOnly = ref(false);

  // 搜索（旧 API，与 filters 映射）
  const searchText = ref('');
  const searchField = ref<SearchFieldKey>('code');
  const searchHistory = ref<SearchHistoryItem[]>([]);

  // 加载
  const loading = ref(false);
  const error = ref<string | null>(null);

  /**
   * 侧栏统计的失效信号。
   *
   * 【背景】SideBar 的计数（收藏数 / 标签数 / 类型数…）只在
   * 「切库」与「totalCount 变化」时才重取。而收藏、打标签、加清单这类操作
   * 只改单条记录的字段，totalCount 一动不动 —— 侧栏数字因此永远停在旧值，
   * 只有切到「我的收藏」触发一次 loadList 才顺带更新（用户反馈
   * 「点了收藏，左侧数量不变，只有点我的收藏才刷新」）。
   *
   * 这里给一个单调递增的版本号：任何会改变统计口径的写库操作都 bump 一次，
   * SideBar 监听它去重取 stats:side。比到处手动调 loadSideStats 更不容易漏。
   */
  const statsVersion = ref(0);
  function bumpStats(): void { statsVersion.value++; }

  /* ---------- filters：面向 UI 层的结构化筛选（VideoToolbar / SearchBar / MainView / Pagination 绑定） ---------- */
  const filters = reactive<VideoFilterState>({
    keyword: '',
    searchField: 'code',
    // 首页默认随机排序：每次打开片库先看到一批不同的影片，而不是永远按番号从头排。
    // 注意「默认排序」是下拉里一个独立选项（映射到 v.VID），与这里说的「初始值」不是一回事。
    sort: 'random',
    asc: false,
    watched: null,
    fav: null,
    rating: null,
    actorId: null,
    favoriteOnly: false,
    videoType: null,
    yearFrom: null,
    yearTo: null,
    monthFrom: null,
    monthTo: null,
    durationFrom: null,
    durationTo: null,
    sizeFrom: null,
    sizeTo: null,
    classify: null,
    classifyValue: null,
    listName: null,
    // 首页默认只看信息完整的影片：库里常有大量未刮削的脏数据（标题=番号、无图无日期），
    // 混在网格里既没信息量又占位。需要看全部时在筛选面板把「刮削」切到「全部」。
    scraped: 'scraped',
    page: 1,
    pageSize: 48,
  });

  /**
   * 默认筛选值（resetFilters 用；排序/分页大小不在重置范围内，属于用户偏好）。
   * scraped 与上面的初始值必须一致：切库、切 Tab、点「重置筛选」都回到这个默认态，
   * 否则用户切一次栏目默认筛选就悄悄消失了。
   */
  const DEFAULT_FILTERS: Omit<VideoFilterState, 'sort' | 'asc' | 'page' | 'pageSize'> = {
    keyword: '',
    searchField: 'code',
    watched: null,
    fav: null,
    rating: null,
    actorId: null,
    favoriteOnly: false,
    videoType: null,
    yearFrom: null,
    yearTo: null,
    monthFrom: null,
    monthTo: null,
    durationFrom: null,
    durationTo: null,
    sizeFrom: null,
    sizeTo: null,
    classify: null,
    classifyValue: null,
    listName: null,
    scraped: 'scraped',
  };

  /**
   * 重置为默认筛选条件（切库 / 左侧导航切换 / 点「重置筛选」时调用）。
   * 「有刮削」是默认态而非用户临时加的条件，所以重置后依然保留；
   * 排序与每页条数属于浏览偏好，保留不动；页码回到第 1 页。
   */
  function resetFilters(): void {
    Object.assign(filters, structuredClone(DEFAULT_FILTERS));
    favoriteOnly.value = false;
    searchText.value = '';
    filters.page = 1;
  }

  /**
   * 切换 Tab / 点左侧导航：先清空旧筛选，再按 Tab.payload 应用该栏目自己的条件。
   * 此前只改 favoriteOnly/fav/watched，keyword、评分、类型、年份等残留下来，
   * 表现为「切到我的收藏却只有两条」这类串味结果。
   */
  function applyTabFilters(payload?: Record<string, any> | null): void {
    resetFilters();
    if (!payload) return;
    const scope = payload.scope as string | undefined;
    if (scope === 'Favorite') {
      filters.favoriteOnly = true;
      filters.fav = 'only';
    } else if (scope === 'RecentPlay') {
      filters.watched = 'watched';
    }
    if (typeof payload.favoriteOnly === 'boolean') filters.favoriteOnly = payload.favoriteOnly;
    // 演员筛选
    if (typeof payload.actorId === 'number' && payload.actorId > 0) filters.actorId = payload.actorId;
    // 分类（类型/系列/工作室/导演/标签）→ classify 精确或模糊匹配
    if (payload.classify && typeof payload.value === 'string' && payload.value) {
      filters.classify = payload.classify;
      filters.classifyValue = payload.value;
    } else if (typeof payload.listName === 'string' && payload.listName) {
      filters.listName = payload.listName;
    } else if (typeof payload.value === 'string' && payload.value) {
      // 兼容旧 payload：退化为番号模糊搜索
      filters.keyword = payload.value;
      filters.searchField = 'code';
    }
    filters.page = 1;
  }

  /* ---------- 双向同步：filters <-> 旧字段（兼容老代码） ---------- */
  // filters -> 旧字段（单向写，保持旧 API 不被破坏但优先用 filters）
  const syncFromFilters = (): void => {
    currentPage.value = filters.page;
    pageSize.value = filters.pageSize;
    sortField.value = filters.sort;
    sortDescending.value = !filters.asc;
    searchText.value = filters.keyword;
    searchField.value = filters.searchField;
    favoriteOnly.value = filters.favoriteOnly;
  };

  /* ---------- computed ---------- */
  const totalPages = computed(() => Math.max(1, Math.ceil(totalCount.value / pageSize.value)));
  const currentCount = computed(() => videoList.value.length);

  /** 面向 UI 的 ViewModel 列表（VideoCard/VideoGrid 绑定） */
  const list = computed<VideoItemDetail[]>(() => VideoUtils.toViewModelList(videoList.value as any));

  /** 演示数据（无 Electron 环境时展示 8 个示例卡片） */
  const DEMO_VIDEOS: Video[] = Array.from({ length: 8 }).map((_, i) => ({
    DataID: 1000 + i,
    DBId: dbStore.currentDbId || 1,
    Title: [
      '示例影片 - 家庭旅行纪录', '示例影片 - 自然风光合集',
      '示例影片 - 生日聚会现场', '示例影片 - 年终总结大会',
      '示例影片 - 产品发布会实况', '示例影片 - 婚礼跟拍精剪',
      '示例影片 - 毕业纪念视频', '示例影片 - 户外运动集锦',
    ][i] || `示例视频 #${i + 1}`,
    Size: 2 ** 30 + i * 1024 * 1024 * 123,
    Path: `D:/Demo/video-${i + 1}.mp4`,
    Hash: '',
    Country: '',
    ReleaseDate: `2024-${String((i % 12) + 1).padStart(2, '0')}-15`,
    ReleaseYear: 2024,
    ViewCount: i * 7,
    DataType: 0,
    Rating: 0, RatingCount: 0, FavoriteCount: i % 3 === 0 ? 1 : 0,
    Genre: i % 2 ? '纪录' : '生活',
    Grade: +(Math.random() * 5).toFixed(1),
    ViewDate: '',
    FirstScanDate: '2024-01-01 00:00:00',
    LastScanDate: '2024-06-15 12:00:00',
    CreateDate: '2024-01-01 00:00:00',
    UpdateDate: '2024-06-15 12:00:00',
    PathExist: 1,
    VID: `DEMO-${String(i + 1).padStart(3, '0')}`,
    VideoType: 0,
    Series: '', Director: '', Studio: '', Publisher: '',
    Plot: '', Outline: '', Duration: 60 + i * 17,
    SubSection: '', ImageUrls: '', WebType: '', WebUrl: '', ExtraInfo: '',
    MVID: 2000 + i,
    ActorNames: i % 4 === 0 ? '演员A, 演员B' : undefined,
  }));

  /* ---------- actions ---------- */

  /** 构建 VideoListQuery（对齐 IPC 参数） */
  function buildQuery(): VideoListQuery {
    // 优先从 filters 同步到旧字段
    syncFromFilters();

    const [field, order] = (() => {
      // SortDict 映射（SortFieldKey → metadata(m)/metadata_video(v) 表字段，必须带表别名）
      // 关键：两表都有 DataID 列，未限定的 DataID 会触发 "ambiguous column name" 使查询整条失败、列表为空。
      // key 为 'default' 的下拉选项映射到 v.VID（番号排序）；
      // 程序初始选中项由 filters.sort 决定（现为 'random' → RANDOM()）。
      const m: Record<string, string> = {
        default: 'v.VID', release: 'm.ReleaseDate', id: 'm.DataID',
        rating: 'm.Rating', hits: 'm.ViewCount', duration: 'm.Duration',
        filesize: 'm.Size', actorCount: 'm.DataID', title: 'm.Title', random: 'RANDOM()',
        // 兼容老枚举值
        VID: 'v.VID', Grade: 'm.Grade', Size: 'm.Size',
        LastScanDate: 'm.LastScanDate', FirstScanDate: 'm.FirstScanDate',
        Title: 'm.Title', ViewCount: 'm.ViewCount', ReleaseDate: 'm.ReleaseDate',
        Duration: 'm.Duration',
      };
      return [m[sortField.value] || 'v.VID', sortDescending.value ? ('DESC' as const) : ('ASC' as const)];
    })();

    // 【修复】直接把「逻辑字段名」（code/title/...）传给后端，
    // 由 metadata.repo 映射到正确的表别名与列并做 LIKE 模糊匹配。
    // 此前这里把 code 映射成 'VID'，后端拼成 m.VID='ipx'
    // ——VID 实际在 metadata_video 上（应为 v.VID），且是精确匹配，
    // 结果就是主窗口搜 "ipx" 这类内容永远搜不到。
    // 与工具栏下拉同一份（@/types 的 SEARCH_FIELDS）：内联过一版，
    // 两边各自增删一次就对不上了（下拉有的这里没有、或反过来）。
    const SUPPORTED_SEARCH_FIELDS = new Set(SEARCH_FIELDS.map(f => String(f.key)));

    const kw = filters.keyword.trim();
    // 演员名搜索走专门的 actorName 过滤（metadata 没有 m.ActorName 列）
    const isActorSearch = filters.searchField === 'actor'

    // 评分区间：'4-5' → gradeFrom/gradeTo；'0' → 未评分（Grade=0）
    // 【修复】此前 filters.rating 只存在前端状态里、从未进入查询条件，
    //        选了「4~5 分」列表毫无变化（筛选项形同虚设）。
    let gradeFrom: number | undefined
    let gradeTo: number | undefined
    if (filters.rating && filters.rating !== 'all') {
      const m = String(filters.rating).match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/)
      if (m) { gradeFrom = Number(m[1]); gradeTo = Number(m[2]) }
      else if (/^\d+(\.\d+)?$/.test(String(filters.rating))) {
        gradeFrom = Number(filters.rating); gradeTo = Number(filters.rating)
      }
    }
    const num = (v: any): number | undefined =>
      (typeof v === 'number' && isFinite(v) && v > 0) ? v : undefined

    /** 年月 → 'YYYY-MM'（月份缺省：下界 01、上界 12，保证「只填年份」仍是整年） */
    const ym = (y: any, m: any, fallbackMonth: number): string | undefined => {
      const yy = num(y)
      if (!yy) return undefined
      const mm = Math.min(12, Math.max(1, Number(num(m)) || fallbackMonth))
      return `${yy}-${String(mm).padStart(2, '0')}`
    }
    const ymFrom = (): string | undefined => ym(filters.yearFrom, filters.monthFrom, 1)
    const ymTo = (): string | undefined => ym(filters.yearTo, filters.monthTo, 12)

    return {
      dbId: dbStore.currentDbId || 0,
      dataType: 0,
      page: filters.page,
      pageSize: filters.pageSize,
      keyword: (!isActorSearch && kw) ? kw : undefined,
      sortField: field,
      sortOrder: order,
      favoriteOnly: filters.favoriteOnly || filters.fav === 'only' || undefined,
      favNot: filters.fav === 'not' || undefined,
      watched: (filters.watched === 'watched' || filters.watched === 'unwatched') ? filters.watched : undefined,
      actorId: filters.actorId || undefined,
      classify: filters.classify || undefined,
      classifyValue: filters.classifyValue || undefined,
      listName: filters.listName || undefined,
      actorName: isActorSearch ? (kw || undefined) : undefined,
      videoType: filters.videoType ?? undefined,
      // 【修复】年份区间此前只按 m.ReleaseYear 比年份，用户想筛「2024 年 3 月以后」
      // 完全表达不出来。现在若有年份就带上月份（未选月时下界取 1 月、上界取 12 月，
      // 于是只填年份的旧行为不变），后端按 'YYYY-MM' 字典序比较 ReleaseDate。
      releaseDateFrom: ymFrom(),
      releaseDateTo: ymTo(),
      releaseYearFrom: num(filters.yearFrom),
      releaseYearTo: num(filters.yearTo),
      durationFrom: num(filters.durationFrom),
      durationTo: num(filters.durationTo),
      // 文件大小：UI 用 MB 输入，DB 存字节
      sizeFrom: num(filters.sizeFrom) ? num(filters.sizeFrom)! * 1024 * 1024 : undefined,
      sizeTo: num(filters.sizeTo) ? num(filters.sizeTo)! * 1024 * 1024 : undefined,
      gradeFrom,
      gradeTo,
      filterField: (!isActorSearch && kw && SUPPORTED_SEARCH_FIELDS.has(filters.searchField))
        ? filters.searchField
        : undefined,
      filterValue: (!isActorSearch && kw) ? kw : undefined,
      // 片库默认隐藏无本地路径的脏数据（迁移导入/扫描未关联的影片）
      hideNoPath: true,
      // 刮削信息筛选：'scraped'=有刮削信息 / 'unscraped'=无刮削信息（残缺）
      scraped: filters.scraped === 'all' || !filters.scraped ? undefined : filters.scraped,
    };
  }

  /**
   * 拉取当前页影片的播放进度（内置播放器写入的续播位置），供卡片显示进度条。
   * 批量查询、失败静默 —— 进度只是锦上添花，不能影响列表本身。
   */
  /**
   * 并发令牌：连续换页 / 筛选时会有多个 loadPlaybackProgress 同时在飞，
   * 先发后到的旧响应会把新列表的进度覆盖回去，表现为进度条「闪一下又变」。
   */
  let progressToken = 0;

  async function loadPlaybackProgress(): Promise<void> {
    // 【修复】此前第一行就把 playbackProgress 清空，再异步取数：
    //   - 每次 loadList 都会让所有进度条先消失再出现 → 肉眼可见的闪烁；
    //   - 若此时 hasApi 尚未就绪（首屏竞态），清空后直接 return，
    //     进度条就再也不回来了（用户反馈「闪烁多次后消失」）。
    // 现在只在**拿到结果**后才替换，且取数失败/环境不可用时保留上一次的值。
    if (!hasApi || !api?.player?.progressMap) return;
    const paths = (videoList.value || [])
      .map((v: any) => String(v.Path || ''))
      .filter(Boolean);
    // 列表瞬时空档（换页/换库的第一帧）不是「没有进度」，不能据此清空
    if (!paths.length) return;
    const token = ++progressToken;
    // 静默读取：拿不到就保留旧值（失败不影响列表本身）
    const map = await runActionData(() => api.player.progressMap(paths), { silent: true });
    if (token !== progressToken) return;      // 已有更新的请求在飞，丢弃本次结果
    if (!map) return;                         // 失败保留旧值，不闪烁
    // 只保留本次查询命中的路径：上一页残留的进度不会串到新列表上
    const wanted = new Set(paths);
    const next: Record<string, { PositionSec: number; DurationSec: number; Finished: boolean }> = {};
    for (const [k, v] of Object.entries(map as Record<string, any>)) {
      if (wanted.has(k) && v) next[k] = v;
    }
    // 【成功空结果必须生效】此前这里有一条「上一份有值就丢弃空结果」的保护，
    // 用于避免配置库偶发读不到时进度条闪烁。但现在这份 map 同时决定「已看」角标：
    // 清掉续播进度 / 换到一批没看过的片之后，空响应若被丢弃，角标会永远停在已看。
    // 读取失败已在上面 `if (!map) return` 拦下（player:progressMap 回 ok:false →
    // runActionData 给 undefined），所以能走到这里的空对象就是库里真的没有进度。
    playbackProgress.value = next;
  }

  /**
   * 单条进度更新（播放器窗口实时推过来）。
   * 之前只有「重新加载列表」才会刷新 playbackProgress，导致必须关掉播放器再刷新页面
   * 才能看到最新进度；现在播放器每写一次进度 / 关闭时就推一次，卡片即时更新。
   */
  function applyProgressUpdate(p: {
    Path: string; PositionSec: number; DurationSec: number; Finished?: boolean | number;
  }): void {
    const path = String(p?.Path || '');
    if (!path) return;
    const pos = Number(p?.PositionSec) || 0;
    const dur = Number(p?.DurationSec) || 0;
    const finished = !!p?.Finished;
    // 【不能按 finished / pos<5 删记录】playbackProgress 同时是「已看」角标的真源：
    // 看完时 pos=片长（>0）、只播了几秒时 0<pos<5，两者都属于「播放过」，
    // 删掉会让刚播完的卡片角标当场变回未看。续播条由 VideoCard.resumeRatio
    // 自己按 Finished / pos<5 / dur<=0 过滤，两者互不干扰。
    // 只有「进度确实为 0 且未看完」才清除（对应从头播放 / 进度归零）。
    if (!finished && pos <= 0) {
      if (!playbackProgress.value[path]) return;
      const next = { ...playbackProgress.value };
      delete next[path];
      playbackProgress.value = next;
      return;
    }
    playbackProgress.value = {
      ...playbackProgress.value,
      [path]: { PositionSec: pos, DurationSec: dur, Finished: finished },
    };
  }

  /**
   * 展示层「已看」的唯一判定：**本片在播放进度表里有记录且进度不为 0**。
   *
   * 不再读 DB 的 ViewCount / ViewDate / video.Watched —— 历史上「打开详情即 +1」
   * 留下的脏数据、以及外部播放器（根本不产生进度）都不应该显示成已看。
   * 用户明确要求不动数据，只在前端展示时按进度校验，因此历史误标行会显示未看。
   *
   * 卡片角标与列表视图都必须走这里，避免两处判定口径再次分叉。
   */
  function watchedOf(v: { Path?: string } | null | undefined): boolean {
    const path = String(v?.Path || '');
    if (!path) return false;                    // 没有本地路径 → 无进度可校验
    const rec = playbackProgress.value[path];
    return !!rec && Number(rec.PositionSec) > 0;
  }

  /**
   * 已观看状态就地更新（主进程 video:watched 广播驱动）。
   *
   * 【注意】卡片「已看 / 未看」角标已改为由 watchedOf() 读播放进度判定，
   * 这里写回的 ViewCount / ViewDate / Watched 只负责让内存里的 DB 字段与库一致、
   * 并失效侧栏统计；筛选（按 ViewDate）和「最近观看」计数仍以这两个字段为准。
   *
   * 【为什么不用 loadList() 重取】首页默认排序是 random，重取会重新洗牌，
   * 用户刚点过的卡片当场跳到别处；而播放只改了一条记录的两个字段，
   * 顺序 / 总数都没变。就地改 videoList 里的那一项，list computed 会重算；
   * VideoGrid 的 listSig 只由长度+Id 序列构成，签名不变，
   * 所以滚动位置和增量挂载数量都不被打回，和收藏的乐观更新是同一套做法。
   *
   * 【为什么同时 bumpStats】侧栏「最近观看」是另一条 SQL 聚合，不失效就停在旧值。
   */
  function applyWatchedUpdate(p: {
    DataID: number; ViewCount?: number; ViewDate?: string;
  }): void {
    const id = Number(p?.DataID);
    if (!Number.isFinite(id) || id <= 0) return;
    const item = videoList.value.find(
      v => Number(v.DataID ?? (v as any).Id) === id,
    ) as any;
    if (item) {
      item.ViewCount = Number(p?.ViewCount) || (Number(item.ViewCount) || 0) + 1;
      item.ViewDate = p?.ViewDate || new Date().toISOString().slice(0, 10);
      // 有些来源会直接带一个 Watched 布尔（没有 ViewCount），显式置真，
      // 免得旧值 false 压过刚写进 DB 的真实状态
      item.Watched = true;
    }
    // 该片不在当前页也要让侧栏计数刷新
    bumpStats();
  }

  /**
   * 把当前网格的「排序 + 全部筛选条件」同步给主进程。
   *
   * 详情窗口是独立渲染进程，读不到这里的 pinia 列表；主进程拿到同一份 VideoListQuery
   * 后能用 MetadataRepo.listRows() 复现**同一条 SQL** 的有序序列，
   * 详情页的「上一部 / 下一部 / 第 N 部」就严格跟随网格当前的排序与筛选。
   * 严格跟随后，用户在网格里按评分排序、或筛了某个演员，翻页顺序也就跟着变。
   */
  function syncDetailScope(q?: VideoListQuery): void {
    if (!hasApi || !api?.window?.setDetailScope) return;
    try {
      api.window.setDetailScope(q || buildQuery());
    } catch { /* 同步失败不影响列表本身，翻页会回退到入库顺序 */ }
  }

  /**
   * loadList 并发令牌。
   * 【坑】连续换 Tab / 改筛选会同时发出多个请求，而「查全库 2000 条」比
   * 「查某个标签 1 条」慢得多 —— 慢的那个后到就会把快的正确结果盖掉，
   * 表现为「点了标签，出来的却是上一个 Tab 的内容」，甚至被一个空结果盖成空白。
   * 每次发起自增，回来时token 对不上就整包丢弃。
   */
  let listToken = 0;

  /** 加载列表（真实IPC调用，失败则回退demo数据） */
  async function loadList(): Promise<void> {
    loading.value = true;
    error.value = null;
    const token = ++listToken;
    try {
      if (!hasApi || !api?.video) {
        // Demo 模式
        videoList.value = DEMO_VIDEOS;
        totalCount.value = DEMO_VIDEOS.length;
        return;
      }
      const q = buildQuery();
      const r = await runAction(() => api.video.list(q), {
        silent: true,
        onError: (msg, kind) => {
          // 保留原来的语义差异：ok:false 只进 error 状态让网格显示原因（不打扰用户），
          // 真正抛异常时才弹窗。
          error.value = msg;
          console.error('[video.store] video:list 失败：', msg, 'kind=', kind, 'query=', JSON.stringify(q));
          if (kind === 'throw') ElMessage.error(`加载视频列表失败：${msg}`);
        },
      });
      if (token !== listToken) return;   // 已被更新的请求取代，丢弃这次结果
      if (r.ok) {
        videoList.value = r.data?.list || [];
        totalCount.value = r.data?.total || 0;
        // 列表就绪 → 把本次的排序/筛选同步给主进程，供详情窗口翻页定位
        syncDetailScope(q);
        void loadPlaybackProgress();
      } else {
        // 【注意】ok:false 不弹窗，只把原因暴露到 error 状态，
        // 让 VideoGrid 的错误态能显示出真实原因（此前会把列表清空却不给任何提示）
        videoList.value = [];
        totalCount.value = 0;
      }
    } finally {
      loading.value = false;
    }
  }

  function setPage(p: number): void {
    if (p < 1 || p > totalPages.value || p === currentPage.value) return;
    currentPage.value = p;
    void loadList();
  }

  function setPageSize(n: number): void {
    if (pageSize.value === n) return;
    pageSize.value = n;
    currentPage.value = 1;
    void loadList();
  }

  function setSort(field: SortFieldKey | string, desc?: boolean): void {
    if (sortField.value === field && typeof desc === 'undefined') {
      sortDescending.value = !sortDescending.value;
    } else {
      sortField.value = field as SortFieldKey;
      if (typeof desc === 'boolean') sortDescending.value = desc;
    }
    filters.sort = field as any;
    filters.asc  = !(sortDescending.value);
    void loadList();
  }

  function setViewMode(mode: ShowImageMode): void {
    showImageMode.value = mode;
  }

  function setImageWidth(w: number): void {
    globalImageWidth.value = Math.min(800, Math.max(150, w));
  }

  /** 执行搜索 + 保存历史 */
  function doSearch(): void {
    const kw = searchText.value.trim() || filters.keyword.trim();
    const fd = (searchField.value || filters.searchField) as SearchFieldKey;
    if (kw) {
      const h = searchHistory.value.filter(x => !(x.text === kw && x.field === fd));
      h.unshift({ text: kw, field: fd, time: Date.now() });
      searchHistory.value = h.slice(0, 20);
    }
    filters.keyword = kw;
    filters.searchField = fd;
    currentPage.value = 1;
    filters.page = 1;
    void loadList();
  }

  function clearSearch(): void {
    if (!searchText.value) return;
    searchText.value = '';
    currentPage.value = 1;
    void loadList();
  }

  function toggleFavoriteOnly(): void {
    favoriteOnly.value = !favoriteOnly.value;
    currentPage.value = 1;
    void loadList();
  }

  return {
    // state
    videoList, totalCount, currentPage, pageSize, totalPages, currentCount,
    globalImageWidth, showImageMode, editMode,
    sortField, sortDescending,
    showFilter, showActorGrid, favoriteOnly,
    searchText, searchField, searchHistory,
    loading, error, currentId,
    filters, playbackProgress, statsVersion,
    // computed
    list,
    // actions
    loadList, setPage, setPageSize, setSort,
    setViewMode, setImageWidth, doSearch, clearSearch, toggleFavoriteOnly,
    resetFilters, applyTabFilters, loadPlaybackProgress, applyProgressUpdate, watchedOf,
    applyWatchedUpdate, buildQuery, syncDetailScope, bumpStats,
  };
});
