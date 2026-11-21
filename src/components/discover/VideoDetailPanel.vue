<!--
  发现栏目 · 影片详情面板（应用内查看）
  背景：榜单卡片此前点击后直接跳外部浏览器，来回切换代价高且看不到预览图/下载链接。
  现在改为在主窗口内右侧抽屉中展示：核心信息 + 预览图 + 评论里抽出的下载/预览链接。

  【结构】Teleport 到 body 的固定浮层：
    - 遮罩（点击关闭）+ 右侧面板（滑入）
    - 头部：番号 / 标题 / 状态标记 / 操作（在库中查看、刷新、浏览器打开、关闭）
    - 主体：封面 + 元信息 → 类别 / 演员 → 预览图（点开大图）→ 下载链接 → 用户评论

  【三个坑，改这里前务必知道】
  1. 浮层必须避开顶部标题栏：无边框窗的 .title-bar 是 z-index 3000 的自定义标题栏，
     .vd-root 若 inset:0 会把头部操作按钮顶到标题栏底下（看得见却点不到）。
  2. 封面此前是 object-fit:cover —— 海报被裁掉一圈「看不全」；现在改 contain 并放大，
     右侧信息同步加大字号，避免「图小、字小、一片空白」。
  3. 大图预览的左右翻页此前等于没有：按钮尺寸小、与关闭手势抢点击、没有键盘与胶片条。
     现在左右按钮独立热区 + ←/→ 键盘 + 底部胶片条 + 封面也进序列。
  远程图可能被墙：封面与预览图都做了「主图 → 镜像兜底 → 占位」三级降级。
-->
<template>
  <Teleport to="body">
    <Transition name="vd">
      <div v-if="visible" class="vd-root">
        <div class="vd-mask" @click="close" />

        <aside class="vd-panel" role="dialog" aria-modal="true" aria-label="影片详情">
          <!-- ===== 头部 ===== -->
          <header class="vd-head">
            <div class="head-main">
            <div class="head-line">
              <span class="vd-vid ds-num">{{ detail?.vid || item?.vid || '—' }}</span>
              <FetchStateTag :loading="loading" :payload="payload" />
              <!--
                入库状态三种：**必须在 succeeded 之后才判定**。
                加载中说「未收录」会闪一下错误的颜色，所以只有 succeeded 出现未命中才给「未收录」。
              -->
              <el-tag v-if="detail?.inLibrary" size="small" type="success" effect="dark">已在库</el-tag>
              <el-tag v-else-if="detail" size="small" type="info" effect="plain">
                {{ detail.vid ? '本地未收录' : '无番号，无法比对本地库' }}
              </el-tag>
              <!--
                意向收藏标记：与「已在库」并列 —— 一个说「本地库里有没有这部片子」，
                一个说「我有没有把它收进清单」，两件事互不蕴含，得各给一个标记。
                取的是本地查到的 wished（点按钮会立刻变），不是 payload 里的快照：
                否则刚点完「收藏」，标记要等到下次重新抓取才跟着变。
              -->
              <el-tag v-if="wished" size="small" type="warning" effect="dark">已收藏</el-tag>
            </div>
              <h3 class="vd-title">{{ detail?.title || item?.title || '影片详情' }}</h3>
            </div>

            <div class="head-ops">
              <el-button
                v-if="detail?.inLibrary || item?.inLibrary"
                size="small"
                type="primary"
                :icon="Search"
                @click="onSearchVid">
                在库中查看
              </el-button>
              <el-button
                size="small"
                :type="wished ? 'warning' : 'default'"
                :icon="wished ? StarFilled : Star"
                :loading="wishPending"
                :title="wished ? '取消意向收藏' : '加入意向收藏（发现 → 意向收藏可查看清单）'"
                @click="onToggleWish">
                {{ wished ? '已收藏' : '收藏' }}
              </el-button>
              <el-button size="small" :icon="Refresh" :loading="loading" @click="() => load(true)">
                刷新
              </el-button>
              <el-button
                size="small"
                :icon="Link"
                title="在系统浏览器中打开详情页"
                @click="openSource">
                浏览器打开
              </el-button>
              <el-button
                size="small"
                :icon="Download"
                :loading="coverDownloading"
                title="把当前封面下载到本地"
                @click="onDownloadCover">
                下载封面
              </el-button>
              <button class="icon-btn" title="关闭（Esc）" @click="close">
                <el-icon><Close /></el-icon>
              </button>
            </div>
          </header>

          <!-- ===== 主体 ===== -->
          <el-scrollbar class="vd-body">
            <!-- 三态块：错误块 / 提示条 / 骨架 / 空态 / 主体，判据统一走 view-state.ts -->
            <StateBlock
              :loading="loading"
              :error="errorText"
              :has-data="!!detail"
              loading-text="基础信息已显示，正在后台补全详情…"
              empty-text="没有解析到影片详情">
              <template #error-action>
                <el-button size="small" :icon="Link" @click="openSource">改为浏览器打开</el-button>
              </template>

              <!-- 骨架：几何是本页特有的（横版电影感构图），留在本地 CSS -->
              <template #skeleton>
                <div class="vd-skeleton">
                  <div class="sk-hero">
                    <div class="ds-skeleton sk-cover"></div>
                    <div class="sk-lines">
                      <div v-for="n in 8" :key="n" class="ds-skeleton sk-line" :style="{ width: `${90 - n * 6}%` }"></div>
                    </div>
                  </div>
                </div>
              </template>

              <template v-if="detail">
              <!-- 概览：横向电影感主视觉
                   构图说明：封面做「模糊铺底 + 前景海报」，海报不再被强制成竖版比例
                   （站点横版封面居多，强拉 147/200 会压出大片灰边）；右侧用
                   评分条 + 信息网格 + 数据轨填满横向空间，避免「左边很高、右边很空」。 -->
              <section class="vd-hero" :class="{ 'no-cover': !coverSrc }">
                <div
                  v-if="coverSrc"
                  class="hero-bg"
                  :style="{ backgroundImage: `url(&quot;${coverSrc}&quot;)` }"
                  aria-hidden="true"></div>
                <div class="hero-scrim" aria-hidden="true"></div>

                <div class="hero-inner">
                  <figure class="cover-box" :class="{ clickable: !!coverSrc }" @click="openLightbox(0)">
                    <img
                      v-if="coverSrc"
                      :src="coverSrc"
                      :alt="detail.vid"
                      referrerpolicy="no-referrer"
                      @error="onCoverError" />
                    <div v-else class="cover-fallback">{{ detail.vid || '—' }}</div>
                    <span v-if="coverSrc" class="cover-zoom" title="点击看大图">
                      <el-icon><ZoomIn /></el-icon>
                    </span>
                  </figure>

                  <div class="hero-info">
                    <!-- 评分：大数字 + 进度条，成为右侧视觉锚点 -->
                    <div class="score-line">
                      <div class="score-num ds-num">{{ detail.rating ? detail.rating.toFixed(2) : '—' }}</div>
                      <div class="score-side">
                        <!-- <span class="score-k">站内评分</span> -->
                        <div class="score-bar" role="presentation">
                          <i :style="{ width: `${Math.min(100, Math.max(0, (detail.rating || 0) * 10))}%` }"></i>
                        </div>
                        <span class="score-sub ds-num">满分 10</span>
                      </div>
                    </div>

                    <div class="meta-grid">
                      <div class="meta-item"> 
                        <span class="k">识别码</span>
                        <span class="v ds-num">{{ detail.vid || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">发行日期</span>
                        <span class="v ds-num">{{ detail.releaseDate || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">时长</span>
                        <span class="v ds-num">{{ detail.duration ? `${detail.duration} 分钟` : '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">导演</span>
                        <span class="v">{{ detail.director || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">制作商</span>
                        <span class="v">{{ detail.maker || '—' }}</span>
                      </div>
                      <div class="meta-item">
                        <span class="k">发行商</span>
                        <span class="v">{{ detail.label || '—' }}</span>
                      </div>
                    </div>

                    <!-- 数据轨：想要 / 看过 / 拥有 -->
                    <div class="stat-rail">
                      <div class="stat">
                        <b class="ds-num">{{ detail.wanted || 0 }}</b>
                        <span>想要</span>
                      </div>
                      <div class="stat">
                        <b class="ds-num">{{ detail.watched || 0 }}</b>
                        <span>看过</span>
                      </div>
                      <!-- <div class="stat">
                        <b class="ds-num">{{ detail.owned || 0 }}</b>
                        <span>拥有</span>
                      </div> -->
                    </div>
                  </div>
                </div>
              </section>

              <!-- 跨站搜索：按番号直达/搜索主流站点（纯链接生成，复用 openInBrowser） -->
              <section v-if="crossSearchLinks.length" class="vd-sec">
                <div class="sec-head">
                  <h4 class="sec-title">跨站搜索</h4>
                  <el-button size="small" text :icon="DocumentCopy" @click="copyVid">复制番号</el-button>
                </div>
                <div class="xsite-row">
                  <el-button
                    v-for="s in crossSearchLinks"
                    :key="s.name"
                    size="small"
                    type="primary"
                    plain
                    :icon="s.icon"
                    :title="`${s.mode} · ${s.url}`"
                    @click="openCrossSearch(s)">
                    {{ s.name }}<span class="xsite-mode">{{ s.mode }}</span>
                  </el-button>
                </div>
              </section>

              <!-- 类别 -->
              <section v-if="detail.genres.length" class="vd-sec">
                <h4 class="sec-title">类别</h4>
                <div class="chip-row">
                  <span v-for="g in detail.genres" :key="g" class="chip">{{ g }}</span>
                </div>
              </section>

              <!-- 演员
                   标记三态必须分清（以前只有「有/没有」两态）：
                     actorId>0  → 已收录（可点，跳本地演员档案）
                     hasLocalImage → 库里没这个人，但磁盘上有历史头像
                     都没有      → 未收录
                   早先这里写的是「已收藏」，与头部「加入意向收藏」按钮同名不同义，
                   两条数据互相矛盾时会让人以为演员已经被收藏了。 -->
              <section v-if="detail.cast.length" class="vd-sec">
                <h4 class="sec-title">演员</h4>
                <div class="cast-row">
                  <!-- 外层不能用 <button>：内部还有「屏蔽」按钮，HTML 禁止 button 嵌套 button。
                       改用 div[role=button] + .self 键盘处理，避免内层按钮回车冒泡触发跳转。 -->
                  <div
                    v-for="c in detail.cast"
                    :key="c.name"
                    role="button"
                    tabindex="0"
                    class="cast-item"
                    :class="{ clickable: !!c.actorId }"
                    :title="castTitle(c)"
                    @click="onCastClick(c)"
                    @keydown.enter.self.prevent="onCastClick(c)"
                    @keydown.space.self.prevent="onCastClick(c)">
                    <div class="avatar">
                      <img
                        v-if="castSrc(c)"
                        :src="castSrc(c)"
                        :alt="c.name"
                        loading="lazy"
                        referrerpolicy="no-referrer"
                        @error="onCastError(c)" />
                      <span v-else class="avatar-ph">{{ Array.from(c.name)[0] || '?' }}</span>
                    </div>
                    <span class="cast-name text-ellipsis">{{ c.name }}</span>
                    <span v-if="c.actorId" class="cast-flag is-owned">已收录</span>
                    <span v-else-if="c.hasLocalImage" class="cast-flag is-image">有头像</span>
                    <span v-else class="cast-flag is-none">未收录</span>
                    <button
                      type="button"
                      class="cast-block-btn"
                      :class="{ on: isCastBlacklisted(c) }"
                      :title="isCastBlacklisted(c) ? '取消屏蔽该演员（不再过滤排行榜）' : '屏蔽该演员（排行榜中隐藏）'"
                      @click.stop="toggleCastBlacklist(c)">
                      {{ isCastBlacklisted(c) ? '已屏蔽' : '屏蔽' }}
                    </button>
                  </div>
                </div>
              </section>

              <!-- 预览图 / 预告片：首格恒为预告片入口（对齐 other-func.js 的 trailer-tile） -->
              <section v-if="detail.thumbs.length || hasTrailerEntry" class="vd-sec">
                <h4 class="sec-title">
                  预览图
                  <span class="sec-count ds-num">{{ detail.thumbs.length + (hasTrailerEntry ? 1 : 0) + (previewSrc ? 1 : 0) }}</span>
                  <!-- 预加载进度：看不到这一行时说明图已经全在本地缓存里了 -->
                  <span v-if="preload.running" class="sec-load ds-num">
                    预加载 {{ preload.done }}/{{ preload.total }}
                  </span>
                  <!-- 在线预览：三源（javfree/projectjav/javstore）预览大图，对齐 other-func2 v3.0.7 -->
                  <el-button
                    class="online-preview-btn"
                    size="small" type="primary" plain
                    :loading="previewLoading"
                    @click="loadOnlinePreview">
                    在线预览
                  </el-button>
                </h4>
                <p v-if="thumbsAllBroken" class="sec-hint">
                  站点预览图在当前网络下不可达（多为图床被墙），可点「浏览器打开」在网页中查看
                </p>
                <div class="thumb-grid">
                  <button
                    v-if="hasTrailerEntry"
                    type="button"
                    class="thumb-tile trailer-tile"
                    title="播放预告片（自动切换可用源）"
                    @click="openTrailer()">
                    <img
                      v-if="coverSrc"
                      class="ds-img-cover trailer-tile-bg"
                      :src="coverSrc"
                      alt="" />
                    <span class="trailer-tile-overlay">
                      <el-icon class="trailer-tile-icon"><VideoPlay /></el-icon>
                      <span class="trailer-tile-text">预告片</span>
                    </span>
                  </button>
                  <!-- 在线预览结果图（三源命中后插入） -->
                  <button
                    v-if="previewSrc"
                    type="button"
                    class="thumb-tile online-preview-tile"
                    :title="`在线预览（${previewSourceName || '三源'}）`"
                    @click="openLightbox(galleryOffset)">
                    <img class="ds-img-cover" :src="previewSrc" alt="在线预览" referrerpolicy="no-referrer" />
                    <span class="online-preview-badge">在线预览</span>
                  </button>
                  <button
                    v-for="(t, i) in detail.thumbs"
                    :key="`${t.full}-${i}`"
                    type="button"
                    class="thumb-tile"
                    :class="{ broken: thumbBroken(i) }"
                    @click="openThumbLightbox(i)">
                    <img class="ds-img-cover"
                      v-if="!thumbBroken(i)"
                      :src="t.thumb"
                      :alt="`预览图 ${i + 1}`"
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="onThumbError(i)" />
                    <span v-else class="tile-ph ds-num">{{ i + 1 }}</span>
                  </button>
                </div>
              </section>

              <!-- T2 在线片源探测：紧跟预览图之后，看图不顺眼就能直接跳站在线看 -->
              <section v-if="detail?.vid" class="vd-sec">
                <div class="sec-head">
                  <h4 class="sec-title">
                    在线片源
                    <span class="sec-count ds-num">{{ streaming.results.length }}</span>
                  </h4>
                  <div class="sec-head-ops">
                    <!-- 不用 :loading：el-button loading 态会禁用点击，探测 10-20s 期间
                         再点「重新探测」完全没反应（用户反馈的 bug）。改为文案提示 +
                         icon 旋转，点击可重入 —— 主进程会 abort 旧探测重启新的一轮。 -->
                    <el-button size="small" type="warning" plain :icon="VideoPlay"
                      :loading="fullVideoLoading"
                      title="解析 MissAV 正片流并用内置播放器播放"
                      @click="playFullVideo">播放正片</el-button>
                    <el-button size="small" text :class="{ 'ss-probing': streaming.loading }"
                      @click="ensureSitesThenProbe(true)">
                      {{ streaming.loading ? '探测中…' : (streaming.probed ? '重新探测' : '开始探测') }}
                    </el-button>
                    <el-popover placement="bottom-end" :width="320" trigger="click">
                      <template #reference>
                        <el-button size="small" text :icon="Setting">设置</el-button>
                      </template>
                      <div class="ss-set">
                        <!-- 快捷项：单行紧凑排布，不再三行大开关占空间 -->
                        <div class="ss-set-quick">
                          <label class="ss-q-item">
                            <el-switch v-model="streamingSettings.hideFailed" size="small" />
                            <span>隐藏无资源</span>
                          </label>
                          <label class="ss-q-item">
                            <el-switch v-model="streamingSettings.multipleNavi" size="small" />
                            <span>多结果回搜索页</span>
                          </label>
                          <label class="ss-q-item">
                            <span>打开方式</span>
                            <el-radio-group v-model="streamingSettings.openMode" size="small">
                              <el-radio-button value="app">程序内</el-radio-button>
                              <el-radio-button value="browser">浏览器</el-radio-button>
                            </el-radio-group>
                          </label>
                        </div>
                        <div class="ss-set-title">
                          启用站点
                          <span class="ss-set-count ds-num">已扫 {{ probeScopedCount }}/{{ enabledSiteCount }}</span>
                          <span class="ss-set-batch">
                            <button type="button" class="ss-batch-btn" @click="batchSites('all')">全选</button>
                            <button type="button" class="ss-batch-btn" @click="batchSites('none')">全不选</button>
                            <button type="button" class="ss-batch-btn" @click="batchSites('default')">默认</button>
                          </span>
                        </div>
                        <div class="ss-set-list">
                          <el-checkbox
                            v-for="s in streamingSiteList"
                            :key="s.name"
                            :model-value="!streamingSettings.disabled.includes(s.name)"
                            :label="s.name"
                            @change="(v: any) => toggleStreamingSite(s.name, v)">
                            <span class="ss-site-name">{{ s.name }}</span>
                            <span v-if="s.ok || s.fail || s.timeout" class="ss-site-stat ds-num">✓{{ s.ok }} ✗{{ s.fail + s.timeout }}</span>
                          </el-checkbox>
                        </div>
                        <p class="ss-set-note">勾选即探测名单，新勾选的只增量扫描</p>
                      </div>
                    </el-popover>
                  </div>
                </div>
                <!-- 偏好筛选（对齐脚本 fullVideoPreference）：纯视图过滤，不重新发请求 -->
                <div class="ss-prefs">
                  <button v-for="p in PREF_OPTIONS" :key="p.key" type="button"
                    class="ss-chip" :class="{ on: streamingPref === p.key }"
                    @click="streamingPref = p.key">{{ p.label }}</button>
                  <span class="ss-pref-note">按站点页面标记过滤</span>
                </div>
                <!-- 探测过程：一张张站点卡片逐个点亮（排队→探测中→终态）。
                     【与结果区并存】重探/增量时已有结果继续展示，本轮探测中的
                     站点单独列在这里，完成后本面板自动消失 -->
                <div v-if="streaming.loading" class="ss-groups ss-probing-panel">
                  <div class="ss-group-head">
                    <span class="ss-dot is-probing" />
                    <span>本轮探测中的站点（其余站点结果保持不变）</span>
                    <span class="ds-num">{{ progressDone }}/{{ streamingProgress.order.length }}</span>
                    <el-icon class="spin" :size="13"><Loading /></el-icon>
                  </div>
                  <div class="ss-grid">
                    <div
                      v-for="name in streamingProgress.order"
                      :key="name"
                      class="ss-card ss-probe-card"
                      :class="'is-' + streamingProgress.items[name]?.status"
                      :title="`${name}：${probeStateText(streamingProgress.items[name])}${streamingProgress.items[name]?.error ? ' · ' + streamingProgress.items[name].error : ''}`">
                      <span class="ss-card-top">
                        <span class="ss-name">{{ name }}</span>
                        <span class="ss-probe-dot" />
                      </span>
                      <span class="ss-card-foot">
                        <span class="ss-state">{{ probeStateText(streamingProgress.items[name]) }}</span>
                      </span>
                    </div>
                  </div>
                </div>
                <div v-if="streaming.results.length" class="ss-groups">
                  <div v-if="streamingFound.length" class="ss-group">
                    <div class="ss-group-head">
                      <span class="ss-dot is-found" />
                      <span>有资源</span>
                      <span class="ds-num">{{ streamingFound.length }}</span>
                    </div>
                    <div class="ss-grid">
                      <!-- 点击在程序内观看（WebContentsView 闭环），不再跳系统浏览器；
                           href 保留（中键/右键仍可走浏览器），左键被内嵌接管 -->
                      <a
                        v-for="r in streamingFound"
                        :key="r.name"
                        class="ss-card is-found"
                        :href="streamingLink(r)"
                        :title="`在程序内观看 ${r.name}（中键=浏览器打开）：${streamingLink(r)}`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <span class="ss-card-ops">
                            <button type="button" class="ss-retry" title="只重新探测该站点"
                              @click.stop.prevent="retrySite(r)">
                              <el-icon :size="12"><Refresh /></el-icon>
                            </button>
                            <el-icon class="ss-card-link"><Monitor /></el-icon>
                          </span>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">程序内观看</span>
                          <span v-if="r.tags" class="ss-tag">{{ r.tags }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                  <p v-else-if="streamingFoundAll.length" class="sec-hint">
                    找到 {{ streamingFoundAll.length }} 个有资源的站点，但没有符合「{{ prefLabel }}」筛选的
                  </p>
                  <div v-if="streamingNoRes.length" class="ss-group is-collapsible">
                    <!-- 组头可点：非「有资源」组默认收起，避免噪声淹没有效结果 -->
                    <button type="button" class="ss-group-head"
                      @click="groupCollapsed.noRes = !groupCollapsed.noRes">
                      <span class="ss-dot is-miss" />
                      <span>无资源</span>
                      <span class="ds-num">{{ streamingNoRes.length }}</span>
                      <el-icon class="ss-caret" :class="{ on: !groupCollapsed.noRes }"><ArrowRight /></el-icon>
                    </button>
                    <div v-show="!groupCollapsed.noRes" class="ss-grid">
                      <a
                        v-for="r in streamingNoRes"
                        :key="r.name"
                        class="ss-card is-miss"
                        :href="r.url"
                        :title="`${r.name}：${r.error || '未命中'}，程序内打开搜索页`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <button type="button" class="ss-retry" :title="`只重新探测 ${r.name}`"
                            @click.stop.prevent="retrySite(r)">
                            <el-icon :size="12"><Refresh /></el-icon>
                          </button>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">{{ r.error || '打开搜索页' }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                  <div v-if="streamingFailed.length" class="ss-group is-collapsible">
                    <button type="button" class="ss-group-head"
                      @click="groupCollapsed.failed = !groupCollapsed.failed">
                      <span class="ss-dot is-failed" />
                      <span>连接失败 / 未探测</span>
                      <span class="ds-num">{{ streamingFailed.length }}</span>
                      <el-icon class="ss-caret" :class="{ on: !groupCollapsed.failed }"><ArrowRight /></el-icon>
                    </button>
                    <div v-show="!groupCollapsed.failed" class="ss-grid">
                      <a
                        v-for="r in streamingFailed"
                        :key="r.name"
                        class="ss-card is-failed"
                        :href="r.url"
                        :title="`${r.name}：${r.error || '网络失败'}，程序内打开`"
                        @click.prevent="openEmbeddedWatch(r)">
                        <span class="ss-card-top">
                          <span class="ss-name">{{ r.name }}</span>
                          <button type="button" class="ss-retry" :title="`只重新探测 ${r.name}`"
                            @click.stop.prevent="retrySite(r)">
                            <el-icon :size="12"><Refresh /></el-icon>
                          </button>
                        </span>
                        <span class="ss-card-foot">
                          <span class="ss-state">{{ r.error || '连接失败' }}</span>
                        </span>
                      </a>
                    </div>
                  </div>
                </div>
                <div v-if="!streaming.loading && !streaming.results.length" class="ss-manual">
                  <p class="sec-hint">结果缓存 24 小时；「重新探测」沿用已成功站点，只重探其余站点。</p>
                  <el-button size="small" :icon="Refresh" @click="ensureSitesThenProbe(true)">全量探测</el-button>
                </div>
              </section>

              <!-- 磁力聚合搜索（other-func2 六引擎）：结果入库持久化，本地优先 + 分源 tab 切换 -->
              <section v-if="detail?.vid" class="vd-sec">
                <div class="sec-head">
                  <h4 class="sec-title">
                    磁力搜索
                    <span class="sec-count ds-num">{{ magnetAggView.length }}</span>
                    <span v-if="magnetLocalTip" class="mg-local-chip" title="数据来自本地数据库，点击重新搜索联网更新">本地 · {{ magnetLocalTip }}</span>
                  </h4>
                  <div class="sec-head-ops">
                    <el-select v-model="magnetAgg.sort" size="small" class="mag-sort">
                      <el-option label="多站来源" value="sources" />
                      <el-option label="体积最大" value="size" />
                      <el-option label="最新发布" value="newest" />
                    </el-select>
                    <el-button size="small" text :icon="Refresh" :class="{ 'ss-probing': magnetAgg.loading }"
                      @click="loadMagnetAgg(true)">
                      {{ magnetAgg.loading ? '搜索中…' : '重新搜索' }}
                    </el-button>
                  </div>
                </div>
                <!-- 引擎 tab：可点击切换（全部=聚合去重；单引擎=该源原始列表）；搜索中逐个点亮 -->
                <div class="mg-engines">
                  <button type="button" class="mg-tab" :class="{ on: magnetAgg.activeTab === 'all' }"
                    @click="magnetAgg.activeTab = 'all'">
                    全部 · {{ magnetAggMerged.length }}
                  </button>
                  <button v-for="e in magnetEngines" :key="e.name" type="button"
                    class="mg-tab" :class="[{ on: magnetAgg.activeTab === e.name }, 'is-' + e.status]"
                    :title="e.name + '：' + (e.status === 'ok' ? e.count + ' 条' : e.status === 'loading' ? '搜索中' : e.status === 'empty' ? '无结果' : e.error || '失败')"
                    @click="magnetAgg.activeTab = e.name">
                    <span class="dot" />
                    {{ e.name }}<template v-if="e.count"> · {{ e.count }}</template>
                  </button>
                  <span v-if="magnetAgg.loading && !magnetAgg.engines.length" class="sec-hint">正在连接磁力搜索引擎…</span>
                </div>
                <!-- 搜索结果：标题 + 体积/日期/来源 + 复制/打开/详情 -->
                <div v-if="magnetAggView.length" class="mag-agg-list">
                  <div v-for="(m, i) in (magnetAgg.showAll || magnetAggView.length <= 30 ? magnetAggView : magnetAggView.slice(0, 30))" :key="m.maglink + i" class="link-row mag-row">
                    <div class="link-main">
                      <div class="link-title" :title="m.title">{{ m.title || m.maglink }}</div>
                      <div class="link-sub">
                        <span v-if="m.size" class="mag-size ds-num">{{ m.size }}</span>
                        <span v-if="m.date" class="ds-num">· {{ m.date }}</span>
                        <template v-if="m.sources">
                          <span class="mg-src-chip" :class="{ multi: m.sources.length > 1 }">{{ m.sources.length }} 站来源</span>
                          <span v-for="s2 in m.sources" :key="s2" class="mag-tag">{{ s2 }}</span>
                        </template>
                        <span v-else class="mg-src-chip">{{ m.engine }}</span>
                      </div>
                    </div>
                    <div class="link-ops">
                      <el-button size="small" :icon="DocumentCopy" title="复制磁力链接"
                        @click="copyText(m.maglink, '磁力链接已复制')">复制</el-button>
                      <el-button size="small" type="primary" :icon="Link" title="唤起系统 BT 客户端"
                        @click="openInBrowser(m.maglink)">打开</el-button>
                      <el-button v-if="m.src" size="small" :icon="Download" title="打开引擎详情页"
                        @click="openInBrowser(m.src)">详情</el-button>
                    </div>
                  </div>
                  <el-button v-if="!magnetAgg.showAll && magnetAggView.length > 30"
                    size="small" text class="mg-more"
                    @click="magnetAgg.showAll = true">
                    展开全部 {{ magnetAggView.length }} 条
                  </el-button>
                </div>
                <p v-else-if="magnetAgg.searched && !magnetAgg.loading" class="sec-hint">
                  <template v-if="magnetAgg.engines.some(e => e.count > 0)">
                    引擎已返回 {{ magnetAgg.engines.reduce((n, e) => n + e.count, 0) }} 条但未能聚合展示，点「重新搜索」重试
                  </template>
                  <template v-else>六个磁力引擎均未搜索到该番号的资源（可点「重新搜索」重试）</template>
                </p>
              </section>

                            <!-- 下载 / 预览链接 -->
              <section v-if="linkGroups.length" class="vd-sec">
                <h4 class="sec-title">
                  资源链接
                  <span class="sec-count ds-num">{{ linkGroups.reduce((n, g) => n + g.items.length, 0) }}</span>
                </h4>
                <div v-for="g in linkGroups" :key="g.kind" class="link-group">
                  <div class="group-head">
                    <span class="group-tag" :class="`t-${g.kind}`">{{ g.label }}</span>
                    <span class="group-count ds-num">{{ g.items.length }}</span>
                  </div>
                  <div v-for="l in g.items" :key="l.url" class="link-row">
                    <div class="link-main">
                      <div class="link-title" :title="l.url">{{ l.title }}</div>
                      <div class="link-sub">
                        <span class="host">{{ l.host }}</span>
                        <span v-if="l.from">· 来自 {{ l.from }}</span>
                        <span v-if="l.date">· {{ l.date }}</span>
                      </div>
                    </div>
                    <div class="link-ops">
                      <el-button size="small" :icon="DocumentCopy" @click="copyLink(l)">复制</el-button>
                      <el-button size="small" type="primary" :icon="Link" @click="openLink(l)">打开</el-button>
                      <el-button
                        v-if="l.kind !== 'magnet'"
                        size="small"
                        :icon="Download"
                        :loading="dlMap[l.url]"
                        @click="downloadLink(l)">下载</el-button>
                    </div>
                  </div>
                </div>
                <p class="sec-hint">链接来自站点评论区，由网友发布，请自行判断安全性</p>
              </section>

              <!-- T3 磁力聚合：标签 + 体积 + 排序 + 筛选 -->
              <section v-if="magnetView.length || magnetItems.length" class="vd-sec">
                <div class="sec-head">
                  <h4 class="sec-title">
                    磁力链接
                    <span class="sec-count ds-num">{{ magnetItems.length }}</span>
                  </h4>
                  <div class="sec-head-ops">
                    <el-select v-model="magnetSort" size="small" class="mag-sort" @change="() => {}">
                      <el-option label="最新" value="newest" />
                      <el-option label="最早" value="oldest" />
                      <el-option label="体积" value="size" />
                    </el-select>
                  </div>
                </div>
                <div v-if="magnetAvailTags.length" class="mag-tags">
                  <button
                    v-for="t in magnetAvailTags"
                    :key="t"
                    type="button"
                    class="mag-tag-chip"
                    :class="{ on: magnetTagFilter.includes(t) }"
                    @click="toggleMagnetTag(t)">{{ t }}</button>
                </div>
                <div v-for="m in magnetView" :key="m.url" class="link-row mag-row">
                  <div class="link-main">
                    <div class="link-title" :title="m.url">{{ m.title || m.url }}</div>
                    <div class="link-sub">
                      <span class="host">{{ m.host }}</span>
                      <span v-if="m.from">· 来自 {{ m.from }}</span>
                      <span v-if="m.date">· {{ m.date }}</span>
                      <span v-if="m.sizeText" class="mag-size ds-num">· {{ m.sizeText }}</span>
                    </div>
                    <div v-if="m.tags.length" class="mag-tags-inline">
                      <span v-for="t in m.tags" :key="t" class="mag-tag">{{ t }}</span>
                    </div>
                  </div>
                  <div class="link-ops">
                    <el-button size="small" :icon="DocumentCopy" @click="copyLink({ url: m.url, rawUrl: m.url, title: m.title, host: m.host, kind: 'magnet', from: m.from, date: m.date } as VideoDetailLink)">复制</el-button>
                    <el-button size="small" type="primary" :icon="Link" @click="openLink({ url: m.url, rawUrl: m.url, title: m.title, host: m.host, kind: 'magnet', from: m.from, date: m.date } as VideoDetailLink)">打开</el-button>
                  </div>
                </div>
                <p v-if="!magnetView.length && magnetItems.length" class="sec-hint">
                  没有符合筛选条件的磁力（已选标签：{{ magnetTagFilter.join(' / ') }}）
                </p>
                <p class="sec-hint">磁力链接来自站点评论区，由网友发布，请自行判断安全性</p>
              </section>

              <!-- 评论 -->
              <section v-if="detail.comments.length" class="vd-sec">
                <h4 class="sec-title">
                  用户评论
                  <span class="sec-count ds-num">{{ detail.comments.length }}</span>
                </h4>
                <div class="cmt-list">
                  <div v-for="c in shownComments" :key="c.id || c.text" class="cmt">
                    <div class="cmt-head">
                      <span class="cmt-user">{{ c.user || '匿名' }}</span>
                      <span v-if="c.rating" class="cmt-score ds-num">{{ c.rating }}</span>
                      <span class="cmt-date ds-num">{{ c.date }}</span>
                    </div>
                    <!-- 正文按片段渲染：[url=…]點擊進入下載[/url] 保留成可点链接 -->
                    <p class="cmt-text">
                      <template v-for="(s, si) in segmentsOf(c)" :key="si">
                        <a
                          v-if="s.type === 'link'"
                          class="cmt-link"
                          :href="s.url"
                          :title="s.url"
                          @click.prevent="openSegLink(s)">{{ s.text }}</a>
                        <span v-else>{{ s.text }}</span>
                      </template>
                    </p>
                  </div>
                </div>
                <button
                  v-if="detail.comments.length > shownComments.length"
                  class="more-btn"
                  @click="showAll = true">
                  展开剩余 {{ detail.comments.length - shownComments.length }} 条
                </button>
              </section>

              <p v-if="payload?.fetchedAtText" class="vd-foot">
                {{ payload.fromCache ? '内容来自本地缓存 · ' : '获取于 ' }}{{ formatFetchAt(payload.fetchedAt || payload.fetchedAtText) }}<template v-if="payload.fromCache">（点「刷新」可联网更新）</template>
              </p>
              </template>
            </StateBlock>
          </el-scrollbar>
        </aside>

        <!-- ===== 预览图大图：左右翻页 + 键盘 + 胶片条 ===== -->
        <Transition name="lb">
          <div v-if="lb.open" class="lb-root" @click.self="lb.open = false">
            <div class="lb-stage">
              <button
                class="lb-nav prev"
                :disabled="gallery.length < 2"
                title="上一张（←）"
                @click.stop="stepLightbox(-1)">
                <el-icon><ArrowLeft /></el-icon>
              </button>

              <div class="lb-frame">
                <img
                  v-if="lbSrc"
                  class="lb-img"
                  :src="lbSrc"
                  :alt="currentLabel"
                  referrerpolicy="no-referrer"
                  @error="onLbError" />
                <div v-else class="lb-broken">
                  <el-icon><PictureFilled /></el-icon>
                  <p>这张图在当前网络下加载失败</p>
                  <el-button size="small" :icon="Link" @click.stop="openCurrentOriginal">
                    用浏览器打开原图
                  </el-button>
                </div>
              </div>

              <button
                class="lb-nav next"
                :disabled="gallery.length < 2"
                title="下一张（→）"
                @click.stop="stepLightbox(1)">
                <el-icon><ArrowRight /></el-icon>
              </button>
            </div>

            <span class="lb-index ds-num">{{ lb.index + 1 }} / {{ gallery.length }}</span>
            <span class="lb-label">{{ currentLabel }}</span>

            <!-- 胶片条：直接跳到某一张，比只能左右点更省事 -->
            <div v-if="gallery.length > 1" class="lb-strip" @click.stop>
              <button
                v-for="(g, i) in gallery"
                :key="`${g.full}-${i}`"
                type="button"
                class="strip-tile"
                :class="{ on: i === lb.index }"
                :title="g.label"
                @click="lb.index = i">
                <img class="ds-img-cover"
                  v-if="!stripBroken(i)"
                  :src="g.thumb"
                  :alt="g.label"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                  @error="onStripError(i)" />
                <span v-else class="strip-ph ds-num">{{ i + 1 }}</span>
              </button>
            </div>

            <button class="icon-btn lb-close" title="关闭（Esc）" @click.stop="lb.open = false">
              <el-icon><Close /></el-icon>
            </button>
          </div>
        </Transition>

        <!-- ===== 预告片播放器（照搬 other-func.js showTrailerOverlay） =====
             <video> 在弹层打开时只创建一次，之后切源 / 切画质复用同一元素：
             MP4 → el.src = url；HLS → hls.js attachMedia 生成 blob: URL。
             舞台内所有提示层都是绝对定位遮罩，与视频互斥，不再叠加。 -->
        <Transition name="lb">
          <div v-if="trailer.open && !trailer.minimized" class="lb-root tp-root" :class="{ 'is-minimized': trailer.minimized }" @click.self="resetTrailer()">
            <div v-if="trailer.minimized" class="tp-mini-row" @click="trailer.minimized = false">
              <el-icon><VideoPlay /></el-icon>
              <span class="text-ellipsis">{{ trailer.title }}</span>
              <span class="tp-state" :class="'is-' + trailerState">{{ trailerStateText }}</span>
              <button class="tp-mini-btn" @click.stop="trailer.minimized = false">恢复</button>
              <button class="tp-mini-btn" @click.stop="resetTrailer()">关闭</button>
            </div>
            <div class="tp-shell">
              <header class="tp-head">
                <div class="tp-head-main">
                  <span class="tp-title">🎞️ {{ trailer.title }}</span>
                  <span v-if="trailer.source" class="tp-source-chip">{{ trailer.source }}</span>
                  <span v-if="trailer.fromSuccess" class="tp-memory-chip">已记住</span>
                  <span class="tp-state" :class="`is-${trailerState}`">{{ trailerStateText }}</span>
                </div>
                <div class="tp-head-ops">
                  <el-button size="small" text :icon="Refresh" :loading="trailer.loading" @click="openTrailer(true)">重新解析</el-button>
                  <el-button v-if="trailer.fromSuccess" size="small" text @click="forgetTrailerSource">忘记此源</el-button>
                  <el-button size="small" text :icon="Download" :disabled="!trailer.playableUrl" @click="downloadTrailer">下载</el-button>
                  <button class="icon-btn tp-min" title="最小化（后台继续解析/播放）" @click.stop="trailer.minimized = true">
                    <el-icon><Minus /></el-icon>
                  </button>
                  <button class="icon-btn tp-close" title="关闭（Esc）" @click.stop="resetTrailer()">
                    <el-icon><Close /></el-icon>
                  </button>
                </div>
              </header>

              <div class="lb-stage trailer-stage tp-stage"
                :class="{ 'is-error': !!trailer.error, 'is-busy': trailer.loading }">
                <video
                  ref="trailerVideoEl"
                  :data-gen="trailer.gen"
                  class="trailer-video"
                  controls
                  autoplay
                  loop
                  playsinline
                  preload="auto"
                  @loadedmetadata="onTrailerProgress"
                  @loadeddata="onTrailerLoaded"
                  @canplay="onTrailerLoaded"
                  @playing="onTrailerPlaying"
                  @timeupdate="onTrailerTimeUpdate"
                  @progress="onTrailerProgress"
                  @ended="onTrailerEnded"
                  @error="onTrailerError"></video>
                <div v-if="trailer.loading" class="tp-overlay tp-loading">
                  <el-icon class="is-loading"><Loading /></el-icon>
                  <span>{{ trailer.loadingText }}</span>
                  <small v-if="trailer.attempts.length">已跳过 {{ trailer.attempts.length }} 次尝试</small>
                </div>
                <div v-else-if="trailer.error" class="tp-overlay tp-broken lb-broken">
                  <el-icon><VideoPlay /></el-icon>
                  <span class="tp-broken-title">{{ trailer.error }}</span>
                  <small class="trailer-fail-note">
                    按脚本逻辑：先由浏览器真实加载当前源，失败切备用线路，仍失败才按已失败来源重新查询
                    （skip=DMM → source=JavTrailers,JavDB）。HLS 源由 hls.js 挂载 MediaSource 播放。
                  </small>
                  <div v-if="trailer.attempts.length" class="trailer-diag">
                    <div v-for="(a, i) in trailer.attempts.slice(-6)" :key="i" class="trailer-diag-row">
                      {{ shortUrl(a.url) }} · {{ a.reason }}
                    </div>
                  </div>
                  <div v-if="trailer.diagnostics.length" class="trailer-diag">
                    <div v-for="(d, i) in trailer.diagnostics" :key="`d${i}`" class="trailer-diag-row">· {{ d }}</div>
                  </div>
                  <el-button size="small" class="tp-retry" :icon="Refresh" @click="openTrailer(true)">重新解析</el-button>
                </div>
                <div v-else-if="trailer.url && !trailer.playing" class="tp-status">
                  {{ trailer.statusText || `正在加载 ${currentIsHls ? 'HLS（hls.js / MediaSource）' : 'MP4（原生播放）'}…` }}
                </div>
              </div>

              <section class="tp-info">
                <div class="tp-addr-row">
                  <span class="tp-addr-label">当前源地址</span>
                  <code class="tp-addr" :class="{ 'is-playable': !!trailer.playableUrl }" :title="trailer.currentUrl">
                    {{ trailer.currentUrl || '等待解析…' }}
                  </code>
                  <el-button v-if="trailer.currentUrl" size="small" text @click="copyUrl(trailer.currentUrl)">复制</el-button>
                  <el-button v-if="trailer.currentUrl" size="small" text @click="openInBrowser(trailer.currentUrl)">打开</el-button>
                </div>
                <div v-if="qualityOptions.length" class="tp-addr-row tp-quality-row">
                  <span class="tp-addr-label">画质</span>
                  <el-select v-model="trailer.quality" size="small" class="tp-quality-select"
                    :disabled="trailer.loading" @change="onQualityChange">
                    <el-option v-for="q in qualityOptions" :key="q.key" :label="q.label" :value="q.key" />
                  </el-select>
                  <span class="tp-hint">{{ currentIsHls ? 'HLS · hls.js / MediaSource' : 'MP4 · 原生播放' }}</span>
                  <span v-if="trailer.endpoint" class="tp-hint">节点 {{ trailer.endpoint }}</span>
                </div>
                <button class="tp-sources-head" type="button" @click="trailer.showSources = !trailer.showSources">
                  <span>备用线路 {{ trailer.urls.length }} 条 · {{ trailer.source || '等待解析' }}</span>
                  <span class="ds-num">{{ trailer.showSources ? '收起 ▲' : '展开 ▼' }}</span>
                </button>
                <div v-if="trailer.showSources" class="tp-sources">
                  <div
                    v-for="(u, i) in trailer.urls"
                    :key="`${i}-${u}`"
                    class="tp-source-row"
                    :class="{
                      'is-current': i === trailer.urlIndex && !trailer.error,
                      'is-ok': trailer.playableUrl === u,
                      'is-fail': sourceStatus(i) === 'fail',
                    }"
                    :title="u"
                    @click="switchTrailerLine(i)">
                    <span class="tp-idx ds-num">{{ i + 1 }}</span>
                    <span class="tp-src-name">{{ lineLabel(u) }}</span>
                    <span class="tp-src-type" :class="{ 'is-hls': isHlsUrl(u) }">
                      {{ isHlsUrl(u) ? 'HLS' : 'MP4' }}
                    </span>
                    <code class="tp-src-url">{{ shortUrl(u) }}</code>
                    <span class="tp-src-state">{{ sourceStatusText(i) }}</span>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Component } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, Close, Search, DocumentCopy, ZoomIn, PictureFilled, Download, VideoPlay, Setting,
  ArrowLeft, ArrowRight, Star, StarFilled, Loading, Monitor,
} from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useImageFallback, useImageFallbackGroup } from '@/composables/use-image-fallback';
import { toFileUrl } from '@/utils/image.utils';
import { formatFetchAt } from '@/utils/format';
import { openInBrowser, openInSiteWindow } from '@/utils/open-external';
import { preloadImages } from '@/utils/image-preload';
import StateBlock from '@/components/common/StateBlock.vue';
import FetchStateTag from './FetchStateTag.vue';
import type {
  VideoDetail, VideoDetailCast, VideoDetailComment, VideoDetailCommentSegment,
  VideoDetailLink, VideoDetailPayload, VideoRankItem, WishInput,
} from '@/types';

const props = defineProps<{ visible: boolean; item?: VideoRankItem | null }>();
const emit = defineEmits<{
  close: [];
  searchVid: [vid: string];
  wishChanged: [];
  /** 点击已收录演员 → 打开演员列表页并选中该演员（actorId + 名字） */
  gotoActor: [actorId: number, name: string];
}>();

const { api, hasApi } = useApi();

const loading = ref(false);
const payload = ref<VideoDetailPayload | null>(null);
const errorText = ref('');
/**
 * in-flight 去重：点击卡片时父组件先设 detailItem（触发 watch(item)）再设
 * detailVisible=true（触发 watch(visible)），两个 watch 在同一 tick 都会调 load(false)。
 * 若不去重，两次请求并发且都在缓存写入前读取 → 双双 miss → 同一 URL 抓两次，
 * UI 便显示「获取于…」（实时）而非缓存。这里是「正在加载的片标识」，force 刷新不受影响。
 */
let inflightKey = '';
/**
 * 图片降级统一走候选链 —— 以前这里散着 5 个 broken Map
 * （coverLevel / brokenThumbs / brokenCast / lbLevels / stripBroken），
 * 每种的边界都不一样（有的少一级就放弃，有的到底了还在加计数）。
 */
const showAll = ref(false);

/**
 * 渐进式详情：列表卡片已知的字段（番号/标题/封面/入库状态）先拼成「种子详情」立刻显示，
 * 完整详情（评分/演员/预览图/评论…）在后台请求，回来后整块替换。
 * 慢站点不再白屏骨架；换片时也不会闪上一部的旧详情（key 不符立刻回退到新片种子）。
 */
function itemKeyOf(it: VideoRankItem | null | undefined): string {
  return `${it?.videoId || ''}|${it?.detailUrl || ''}|${it?.vid || ''}`;
}
/** payload 绑定的片标识：只在 load 成功后写入，换片瞬间与 item 不符 */
const activeDetailKey = ref('');
const seedDetail = computed<VideoDetail | null>(() => {
  const it = props.item;
  if (!it) return null;
  return {
    videoId: it.videoId || '',
    vid: it.vid || '',
    title: it.title || '',
    coverUrl: it.coverUrl || '',
    coverFallbackUrl: it.coverFallbackUrl || '',
    releaseDate: '', duration: 0, director: '', maker: '', label: '',
    rating: 0, genres: [], cast: [], thumbs: [], links: [], comments: [],
    wanted: 0, watched: 0, owned: 0,
    sourceUrl: it.detailUrl || '',
    inLibrary: it.inLibrary, dataId: it.dataId,
    localCoverPath: it.localCoverPath, wished: it.wished,
  };
});
const detail = computed<VideoDetail | null>(() =>
  payload.value && activeDetailKey.value === itemKeyOf(props.item)
    ? payload.value.detail
    : seedDetail.value,
);

/* ---------- 封面：本地已入库 → 主图 → 镜像 ---------- */
const { src: coverSrc, onError: onCoverError } = useImageFallback(() => {
  const d = detail.value;
  const out: string[] = [];
  if (d) {
    if (d.localCoverPath) out.push(toFileUrl(d.localCoverPath));
    if (d.coverUrl) out.push(d.coverUrl);
    if (d.coverFallbackUrl) out.push(d.coverFallbackUrl);
  }
  // 详情封面改为后台本地化后，首次返回可能还是远程地址；若图床被墙裂图，
  // 退回列表卡片那张（用户点进来前就已经看得到），不让首屏开天窗。
  const it = props.item;
  if (it?.localCoverPath) out.push(toFileUrl(it.localCoverPath));
  if (it?.coverUrl) out.push(it.coverUrl);
  if (it?.coverFallbackUrl) out.push(it.coverFallbackUrl);
  return out;
});

/* ---------- 演员头像：本地优先（key 用演员对象，换影片自动重来） ----------
   注意这里只有一级候选：主进程已经把「本地头像 vs 远程地址」的决策做完了
   （见 discovery-service.resolveLocalActorAvatar），渲染层再叠一条远程地址反而会让
   已经在本地的演员走一遍网络。 */
const castImgs = useImageFallbackGroup<VideoDetailCast>((c) => [
  c.localAvatarPath ? toFileUrl(c.localAvatarPath) : '',
]);

function castSrc(c: VideoDetailCast): string {
  return castImgs.srcOf(c);
}
function onCastError(c: VideoDetailCast): void {
  castImgs.onError(c);
}

/** 演员项提示：把「为什么是这个标记」讲清楚，否则三个色标没法自己解释 */
function castTitle(c: VideoDetailCast): string {
  if (c.actorId) {
    const alias = c.localAlias ? `（本地库中记为「${c.localAlias}」）` : '';
    return `本地演员库已收录${alias}，点击查看演员档案`;
  }
  if (c.hasLocalImage) return '本地演员库未收录（仅有历史缓存头像），同步演员后可查看档案';
  return '本地演员库未收录';
}

/** 点击演员演员：已收录 → 跳本地演员档案；未收录 → 只提示，不放一个点了没反应的按钮 */
function onCastClick(c: VideoDetailCast): void {
  if (!c.actorId) {
    ElMessage.info(`本地演员库未收录「${c.name}」，同步该演员后可查看档案`);
    return;
  }
  emit('gotoActor', c.actorId, c.localAlias || c.name);
}

/* ---------- T3 演员黑名单：本地名单，可在详情面板屏蔽/取消，排行榜据此过滤 ---------- */
const castBlacklist = ref<Set<string>>(new Set());

async function loadCastBlacklist(): Promise<void> {
  const r = await runActionData(() => api.discovery.blacklistActors(), { silent: true });
  if (r?.names) castBlacklist.value = new Set(r.names.map(n => n.toLowerCase()));
}

function isCastBlacklisted(c: VideoDetailCast): boolean {
  return castBlacklist.value.has(c.name.toLowerCase());
}

async function toggleCastBlacklist(c: VideoDetailCast): Promise<void> {
  const r = await runActionData(
    () => api.discovery.toggleActorBlacklist({
      name: c.name,
      starId: c.actorId ? String(c.actorId) : undefined,
    }),
    { label: '更新屏蔽名单' },
  );
  if (r) {
    castBlacklist.value = new Set(r.list.map(n => n.toLowerCase()));
    ElMessage.success(r.blacklisted ? `已屏蔽「${c.name}」` : `已取消屏蔽「${c.name}」`);
  }
}

/* 以下副作用只跟「真详情」走：种子详情只是列表已有字段的即时回显，
   不该触发清缓存/预加载/探测这类昂贵动作（否则每次点卡片都白跑一遍）。 */
watch(() => payload.value?.detail, () => {
  // 换片：在线预览结果清空（主进程会话缓存会兜底，重新点按钮即时回显）
  previewSrc.value = '';
  previewSourceName.value = '';
  void loadCastBlacklist();
});

/* ---------- 预览图 ---------- */
const thumbImgs = useImageFallbackGroup<number>((i) => [detail.value?.thumbs?.[i]?.thumb || '']);

function thumbBroken(i: number): boolean {
  return thumbImgs.isBroken(i);
}
function onThumbError(i: number): void {
  thumbImgs.onError(i);
}
const thumbsAllBroken = computed(() => {
  const d = detail.value;
  if (!d || !d.thumbs.length) return false;
  return d.thumbs.every((_, i) => thumbImgs.isBroken(i));
});

/* ---------- 大图浏览 ----------
   序列 = [封面, ...预览图]：封面也常是唯一能看清海报的地方。
   openLightbox(0) 是封面，预览图从第 1 项起。 */
interface GalleryItem { thumb: string; full: string; label: string }

/* ---------- 在线预览（三源预览大图，对齐 other-func2.js v3.0.7 的 Ka 模块） ----------
 *  依次尝试 javfree → projectjav → javstore 抽预览大图；结果插入灯箱画廊（封面之后）。
 *  截图索引因此 +1，模板统一走 openThumbLightbox(i) 计算偏移。 */
const previewSrc = ref('');
const previewSourceName = ref('');
const previewLoading = ref(false);
const galleryOffset = computed(() => 1 + (previewSrc.value ? 1 : 0));
function openThumbLightbox(i: number): void {
  openLightbox(galleryOffset.value + i);
}
async function loadOnlinePreview(): Promise<void> {
  const vid = detail.value?.vid || props.item?.vid || '';
  if (!vid) return;
  // 已拿到过预览图：直接看大图，不再请求（主进程会话缓存同样兜底）
  if (previewSrc.value) { openLightbox(galleryOffset.value); return; }
  if (!hasApi || !api?.discovery?.previewImage) {
    ElMessage.warning('当前环境不支持在线预览');
    return;
  }
  previewLoading.value = true;
  const r = await runAction(() => api.discovery.previewImage({ vid }), {
    silent: true, label: '在线预览',
  });
  previewLoading.value = false;
  if (r.ok && r.data?.url) {
    previewSrc.value = r.data.url;
    previewSourceName.value = r.data.source === 'cache' ? '缓存' : (r.data.source || '');
    openLightbox(galleryOffset.value);
  } else {
    ElMessage.warning('未找到预览图（已尝试 javfree / projectjav / javstore 三源）');
  }
}

const gallery = computed<GalleryItem[]>(() => {
  const d = detail.value;
  if (!d) return [];
  const out: GalleryItem[] = [];
  if (coverSrc.value) out.push({ thumb: coverSrc.value, full: coverSrc.value, label: '封面' });
  if (previewSrc.value) {
    out.push({ thumb: previewSrc.value, full: previewSrc.value, label: `在线预览${previewSourceName.value ? `（${previewSourceName.value}）` : ''}` });
  }
  (d.thumbs || []).forEach((t, i) => {
    out.push({ thumb: t.thumb || t.full, full: t.full || t.thumb, label: `截图 ${i + 1}` });
  });
  return out;
});

const lb = reactive({ open: false, index: 0 });
/** 大图降级：原图(full) → 缩略图(thumb) → 放弃 */
const lbImgs = useImageFallbackGroup<number>((i) => {
  const it = gallery.value[i];
  return it ? [it.full, it.thumb] : [];
});
/** 胶片条缩略图降级 */
const stripImgs = useImageFallbackGroup<number>((i) => [gallery.value[i]?.thumb || '']);

const currentItem = computed<GalleryItem | null>(() => gallery.value[lb.index] || null);
const currentLabel = computed(() => currentItem.value?.label || '预览图');

const lbSrc = computed<string>(() => lbImgs.srcOf(lb.index));

function onLbError(): void {
  lbImgs.onError(lb.index);
}
function onStripError(i: number): void {
  stripImgs.onError(i);
}
function stripBroken(i: number): boolean {
  return stripImgs.isBroken(i);
}

/** 换了一部影片：按数字下标存的降级记录要清掉，否则上一部的"图挂了"会连累下一部 */
watch(() => payload.value?.detail, () => {
  thumbImgs.reset();
  stripImgs.reset();
  lbImgs.reset();
});

/* ---------- 图片预加载 ----------
   详情 panel 里十几张远程预览图，纯靠 <img loading="lazy"> 是「滚到哪才下载」，
   于是每滚一格都白块很久。这里在详情到手的第一时间把图拉进浏览器缓存，
   滚动时直接命中 —— 顺序也有讲究：封面（立刻要看）→ 预览图。 */
const preload = reactive({ running: false, done: 0, total: 0 });
/** 上一批预加载的取消器：换片 / 关面板时掐掉，别让旧请求抢新图的带宽 */
let preloadCtrl: AbortController | null = null;

function cancelPreload(): void {
  try { preloadCtrl?.abort() } catch { /* ignore */ }
  preloadCtrl = null;
  preload.running = false;
}

async function startPreload(): Promise<void> {
  cancelPreload();
  const d = detail.value;
  if (!d) return;
  // 过滤掉空串：进度条分母要等于「真的要下的图」，不能把没有封面也算进去
  const urls = [coverSrc.value, ...(d.thumbs || []).map(t => t.thumb || '')].filter(Boolean) as string[];
  if (!urls.length) return;
  const ctrl = new AbortController();
  preloadCtrl = ctrl;
  preload.running = true;
  preload.done = 0;
  preload.total = urls.length;
  // 封面先单发（并发 1），再拉预览图：第一屏要尽快可看
  await preloadImages([urls[0]], { concurrency: 1, timeoutMs: 15_000, signal: ctrl.signal });
  if (ctrl.signal.aborted) return;
  preload.done = 1;
  await preloadImages(urls.slice(1), {
    concurrency: 4,
    timeoutMs: 20_000,
    signal: ctrl.signal,
    onProgress: p => { preload.done = Math.min(urls.length, p.done + 1) },
  });
  if (ctrl.signal.aborted) return;
  preload.running = false;
}

watch(() => payload.value?.detail, () => { void startPreload(); });

/** 大图浏览：把当前 + 相邻两张的大图提前拉下来，左右翻页才不会每张都等。
    只预热相邻 —— 全部大图动辄几十 MB，没必要也没意义。 */
function preloadNeighbors(): void {
  const g = gallery.value;
  if (g.length < 2) return;
  const n = g.length;
  const idx = [(lb.index + n - 1) % n, lb.index, (lb.index + 1) % n];
  const urls = idx.map(i => g[i]?.full || g[i]?.thumb || '');
  void preloadImages(urls.filter(Boolean), { concurrency: 2, timeoutMs: 25_000 });
}

function openLightbox(i: number): void {
  if (!gallery.value.length) return;
  lb.index = Math.min(Math.max(0, i), gallery.value.length - 1);
  lb.open = true;
  nextTick(() => { preloadNeighbors(); });
}
function stepLightbox(step: number): void {
  const n = gallery.value.length;
  if (!n) return;
  lb.index = (lb.index + step + n) % n;
  preloadNeighbors();
}

function openCurrentOriginal(): void {
  openInBrowser(currentItem.value?.full || currentItem.value?.thumb);
}

/* ---------- 评论片段：链接可点 ---------- */
function segmentsOf(c: VideoDetailComment): VideoDetailCommentSegment[] {
  if (Array.isArray(c.segments) && c.segments.length) return c.segments;
  return [{ type: 'text', text: c.text || '' }];
}

function openSegLink(s: VideoDetailCommentSegment): void {
  openInBrowser(s.url);
}

/* ---------- 链接分组 ---------- */
const LINK_LABEL: Record<VideoDetailLink['kind'], string> = {
  download: '下载',
  preview: '在线预览',
  magnet: '磁力链接',
};
const linkGroups = computed(() => {
  const d = detail.value;
  if (!d) return [];
  // 磁力单独成区（带标签/体积/排序），这里只收下载 + 预览
  const order: VideoDetailLink['kind'][] = ['download', 'preview'];
  return order
    .map(kind => ({
      kind,
      label: LINK_LABEL[kind],
      items: d.links.filter(l => l.kind === kind),
    }))
    .filter(g => g.items.length);
});

/* ---------- T3 磁力聚合：从磁力名解析标签（4K/字幕/无码/破解…）+ 体积，支持排序与筛选 ---------- */
interface MagnetItem {
  url: string;
  title: string;
  host: string;
  from?: string;
  date?: string;
  tags: string[];
  sizeMB?: number;
  sizeText?: string;
}

// 标签规则：顺序即展示顺序；「无码」优先于「有码」，避免 uncensored 同时命中两者
const MAGNET_TAG_RULES: { re: string; label: string }[] = [
  { re: '4k|2160p|uhd', label: '4K' },
  { re: '字幕|中字|subtitle|chs|chinese', label: '字幕' },
  { re: '無碼|无码|uncensored', label: '无码' },
  { re: '有碼|有码|censored', label: '有码' },
  { re: '破解|leak|leaked|decensored', label: '破解' },
  { re: 'cimu|cihu|无修正|无修正版', label: '无修正' },
  { re: '修正|有修正', label: '有修正' },
  { re: 'freeleech|免费', label: '免费' },
  { re: '1080p|fhd', label: '1080P' },
  { re: '720p|hd', label: '720P' },
];
const MAGNET_TAG_RES = MAGNET_TAG_RULES.map(r => ({ re: new RegExp(r.re, 'i'), label: r.label }));

function parseMagnetTags(title: string): string[] {
  const tags: string[] = [];
  const isUncensored = /無碼|无码|uncensored/i.test(title);
  for (const rule of MAGNET_TAG_RES) {
    if (!rule.re.test(title)) continue;
    if (rule.label === '有码' && isUncensored) continue; // 无码优先
    if (!tags.includes(rule.label)) tags.push(rule.label);
  }
  return tags;
}

function parseMagnetSize(title: string): { sizeMB?: number; sizeText?: string } {
  const m = title.match(/([\d.]+)\s*(?:GB|GiB|MB|MiB)/i);
  if (!m) return {};
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return {};
  const unit = (m[0].match(/(GB|GiB|MB|MiB)/i)?.[0] || 'MB').toUpperCase();
  const sizeMB = unit.startsWith('G') ? n * 1024 : n;
  return { sizeMB, sizeText: m[0].replace(/\s+/g, '').toUpperCase() };
}

const magnetItems = computed<MagnetItem[]>(() => {
  const d = detail.value;
  if (!d) return [];
  return d.links
    .filter(l => l.kind === 'magnet')
    .map(l => {
      const title = l.title || '';
      return {
        url: l.url,
        title,
        host: l.host,
        from: l.from,
        date: l.date,
        tags: parseMagnetTags(title),
        ...parseMagnetSize(title),
      };
    });
});

const magnetAvailTags = computed<string[]>(() => {
  const set = new Set<string>();
  for (const m of magnetItems.value) m.tags.forEach(t => set.add(t));
  // 按规则顺序稳定排序，未命中规则的（理论上没有）追加在末尾
  const ordered = MAGNET_TAG_RULES.map(r => r.label).filter(l => set.has(l));
  const extra = [...set].filter(l => !ordered.includes(l));
  return [...ordered, ...extra];
});

const magnetSort = ref<'newest' | 'oldest' | 'size'>('newest');
const magnetTagFilter = ref<string[]>([]);

function dateRank(date?: string): number {
  if (!date) return 0;
  const t = Date.parse(date);
  return Number.isFinite(t) ? t : 0;
}

const magnetView = computed<MagnetItem[]>(() => {
  let list = magnetItems.value;
  if (magnetTagFilter.value.length) {
    list = list.filter(m => m.tags.some(t => magnetTagFilter.value.includes(t)));
  }
  const arr = [...list];
  if (magnetSort.value === 'size') {
    arr.sort((a, b) => (b.sizeMB ?? -1) - (a.sizeMB ?? -1));
  } else if (magnetSort.value === 'oldest') {
    arr.sort((a, b) => dateRank(a.date) - dateRank(b.date));
  } else {
    arr.sort((a, b) => dateRank(b.date) - dateRank(a.date));
  }
  return arr;
});

function toggleMagnetTag(tag: string): void {
  const has = magnetTagFilter.value.includes(tag);
  magnetTagFilter.value = has
    ? magnetTagFilter.value.filter(t => t !== tag)
    : [...magnetTagFilter.value, tag];
}


async function copyLink(l: VideoDetailLink): Promise<void> {
  try {
    await navigator.clipboard?.writeText(l.url);
    ElMessage.success('已复制链接');
  } catch {
    ElMessage.warning('复制失败，请手动选取');
  }
}

/** 任意文本复制（磁力搜索结果用） */
async function copyText(text: string, tip = '已复制'): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
    ElMessage.success(tip);
  } catch {
    ElMessage.warning('复制失败，请手动选取');
  }
}

/** 在线详情跳转（对齐 other-func2 v3.0.8 的 dialogOpenDetail）：
 *  预览类链接（在线播放页）→ 应用内窗口打开，不离开应用；失败兜底系统浏览器。
 *  下载/网盘类保持系统浏览器（窗口里没有网盘登录态）。 */
async function openLink(l: VideoDetailLink): Promise<void> {
  if (l.kind === 'preview') {
    const opened = await openInSiteWindow(l.url, detail.value?.vid || '在线预览');
    if (opened) return;
  }
  openInBrowser(l.url);
}

function openSource(): void {
  openInBrowser(detail.value?.sourceUrl || props.item?.detailUrl);
}

/* ---------- T1a 跨站搜索：按番号直达/搜索主流站点（纯外链，复用 openInBrowser） ----------
   URL 模板取自 Tampermonkey/jumpvideo.js 的站点表：只挑 {{code}} 直接换成 VID 即可用的，
   需要 codeFormater 补零的 FANZA 详情式 URL 不在此列，改用 DMM 站内搜索。
   「直达」型把番号拼进影片页路径，「搜索」型走站内搜索；都是系统浏览器外链。 */
interface CrossSiteLink {
  name: string;
  url: string;
  icon: Component;
  /** 直达 / 搜索，仅用于按钮小字与 hover 提示 */
  mode: '直达' | '搜索';
}
const crossSearchLinks = computed<CrossSiteLink[]>(() => {
  const vid = String(detail.value?.vid || props.item?.vid || '').trim();
  if (!vid) return [];
  const q = encodeURIComponent(vid);
  const lower = encodeURIComponent(vid.toLowerCase());
  return [
    { name: 'JavDB', mode: '搜索', icon: Search, url: `https://javdb.com/search?q=${q}` },
    { name: 'JavBus', mode: '直达', icon: Link, url: `https://www.javbus.com/${q}` },
    { name: 'JavLibrary', mode: '搜索', icon: Search, url: `https://www.javlibrary.com/cn/vl_searchbyid.php?keyword=${q}` },
    { name: 'Jable', mode: '直达', icon: Link, url: `https://jable.tv/videos/${lower}/` },
    { name: 'MISSAV', mode: '直达', icon: Link, url: `https://missav.ws/${lower}/` },
    { name: 'Supjav', mode: '搜索', icon: Search, url: `https://supjav.com/zh/?s=${q}` },
    { name: '123av', mode: '搜索', icon: Search, url: `https://123av.com/zh/search?keyword=${q}` },
    { name: 'FANZA', mode: '搜索', icon: Search, url: `https://video.dmm.co.jp/av/list/?key=${q}` },
  ];
});
/** 跨站搜索按钮（对齐 dialogOpenDetail）：应用内窗口打开，失败兜底系统浏览器 */
async function openCrossSearch(s: { url: string; name?: string }): Promise<void> {
  const vid = String(detail.value?.vid || props.item?.vid || '').trim();
  const opened = await openInSiteWindow(s.url, vid ? `${s.name ?? '站点'} · ${vid}` : (s.name ?? '站点'));
  if (!opened) openInBrowser(s.url);
}
/** 复制番号：粘到任意站点 / 下载工具 / 播放器里搜索，比逐个点站点更通用 */
async function copyVid(): Promise<void> {
  const vid = String(detail.value?.vid || props.item?.vid || '').trim();
  if (!vid) return;
  if (!navigator.clipboard?.writeText) {
    ElMessage.warning('当前环境不支持剪贴板，请手动选中头部番号文本');
    return;
  }
  try {
    await navigator.clipboard.writeText(vid);
    ElMessage.success(`已复制番号 ${vid}`);
  } catch {
    ElMessage.warning('复制失败，请手动选中头部番号文本');
  }
}

/* ---------- T2 在线片源探测：按番号探测主流站点，绿=有资源/红=无资源 ----------
   主进程负责：并发 3 / 单站 6s / 总预算 12s / 失败站点熔断 / 30 分钟缓存。
   【2026-11-04】旧实现在 watch(detail) 里自动全站探测，墙内会瞬间挂起几十条
   TLS 连接并刷屏 ERR_CONNECTION_*，用户反馈「程序卡死」。现改为手动触发；
   视图类开关（隐藏无资源 / 多结果回退）纯前端即时生效，不再重发网络请求。 */
interface StreamingResult {
  name: string;
  url: string;
  found: boolean;
  /** 四态结果（主进程明确给出，UI 按它分组）：ok/miss/error/skipped */
  status?: 'ok' | 'miss' | 'error' | 'skipped';
  resultLink?: string;
  tags?: string;
  error?: string;
  multipleRes?: boolean;
}
const streaming = reactive({ loading: false, results: [] as StreamingResult[], probed: false, scope: '' as '' | 'auto' | 'full' });
/**
 * 探测过程：start 事件下发本轮站点名单 → 渲染成卡片网格（排队/探测中），
 * 每站完成立即点亮终态（有资源/无资源/失败），全部完成后收拢成正常结果组。
 */
const streamingProgress = reactive({
  active: false,
  order: [] as string[],
  items: {} as Record<string, { status: 'queued' | 'probing' | 'ok' | 'miss' | 'error' | 'skipped'; error?: string }>,
});
const progressDone = computed(() => streamingProgress.order
  .filter(n => streamingProgress.items[n] && streamingProgress.items[n].status !== 'queued' && streamingProgress.items[n].status !== 'probing').length);
function onStreamingProgress(ev: any): void {
  // vid 用原始值比对（主进程事件里的 vid 未做规整转换）
  const cur = normalizeVidOf(detail.value?.vid || props.item?.vid);
  if (!ev || !ev.vid || String(ev.vid).trim().toLowerCase() !== cur) return;
  if (ev.status === 'start') {
    streamingProgress.active = true;
    streamingProgress.order = Array.isArray(ev.sites) ? [...ev.sites] : [];
    streamingProgress.items = {};
    for (const n of streamingProgress.order) {
      streamingProgress.items[n] = { status: 'queued' };
    }
    return;
  }
  if (!ev.name) return;
  if (!(ev.name in streamingProgress.items)) streamingProgress.order.push(ev.name);
  streamingProgress.items[ev.name] = { status: ev.status || 'probing', error: ev.error };
}
/** 与主进程 normalizeVid 对齐的轻量规整（大小写），用于过滤其他影片的进度事件 */
function normalizeVidOf(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}
/** 探测卡片的状态文案 */
function probeStateText(it?: { status?: string; error?: string }): string {
  const s = it?.status || 'queued';
  if (s === 'queued') return '排队中';
  if (s === 'probing') return '探测中…';
  if (s === 'ok') return '有资源';
  if (s === 'miss') return '无资源';
  if (s === 'skipped') return '已跳过';
  return it?.error || '连接失败';
}
/** 非「有资源」组默认收起：点组头展开查看 */
const groupCollapsed = reactive({ noRes: true, failed: true });
/** 探测进度监听注销句柄（onMounted 注册） */
let unsubStreamingProgress: (() => void) | null = null;
/** 磁力聚合搜索进度监听注销句柄 */
let unsubMagnetProgress: (() => void) | null = null;

/** 单站重探：只重探指定站点，其余沿用缓存结果（合并后覆盖展示） */
async function retrySite(r: StreamingResult): Promise<void> {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid) return;
  const seq = ++streamingSeq;
  streaming.loading = true;
  try {
    const res = await runActionData(
      () => api.discovery.probeStreaming({
        vid,
        hideFailed: false,
        multipleNavi: false,
        disabled: streamingSettings.disabled,
        retrySites: [r.name],
      }),
      { silent: true },
    );
    if (res && seq === streamingSeq) {
      streaming.results = res;
      streaming.probed = true;
      streaming.scope = 'full';
    }
  } finally {
    if (seq === streamingSeq) streaming.loading = false;
  }
}
/** 未筛选的「有资源」集合：偏好过滤后为空时用于提示「有结果但不匹配」 */
const streamingFoundAll = computed(() => streaming.results.filter(r => r.found));
/** 归一四态：旧缓存结果没有 status，按 error 文案推断（未匹配/无节点/HTTP=miss，其余=error） */
function resultStatus(r: StreamingResult): 'ok' | 'miss' | 'error' | 'skipped' {
  if (r.status) return r.status;
  if (r.found) return 'ok';
  const e = r.error || '';
  return /未匹配|页面无影片|HTTP \d/.test(e) ? 'miss' : 'error';
}
/** 偏好筛选（对齐脚本 fullVideoPreference）：只过滤「有资源」组 */
const PREF_OPTIONS: Array<{ key: 'all' | 'sub' | 'leak'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'sub', label: '字幕' },
  { key: 'leak', label: '无码' },
];
const streamingPref = ref<'all' | 'sub' | 'leak'>('all');
const streamingFound = computed(() => streaming.results.filter(r => r.found && prefMatch(r)));
/** 无资源：站点可达但该番号没内容（未匹配/404）——可打开搜索页手动找 */
const streamingNoRes = computed(() => streamingSettings.hideFailed
  ? [] : streaming.results.filter(r => resultStatus(r) === 'miss'));
/** 连接失败 / 未探测：超时、被重置、熔断跳过——网络问题，点开也可能手动访问 */
const streamingFailed = computed(() => streamingSettings.hideFailed
  ? [] : streaming.results.filter(r => resultStatus(r) === 'error' || resultStatus(r) === 'skipped'));
const prefLabel = computed(() => streamingPref.value === 'sub' ? '有字幕' : streamingPref.value === 'leak' ? '无码' : '全部');
/** 启用站点数：设置里没勾掉的（= 本次探测的目标总数，与外侧结果数同口径） */
const enabledSiteCount = computed(() => streamingSiteList.value
  .filter(s => !streamingSettings.disabled.includes(s.name)).length);
/** 本次已扫描数：当前探测结果里属于启用名单的站点数 —— 与外侧「在线片源 N」一致 */
const probeScopedCount = computed(() => {
  const enabled = new Set(streamingSiteList.value
    .filter(s => !streamingSettings.disabled.includes(s.name)).map(s => s.name));
  return streaming.results.filter(r => enabled.has(r.name)).length;
});
function prefMatch(r: StreamingResult): boolean {
  if (streamingPref.value === 'all') return true;
  const tags = r.tags || '';
  return streamingPref.value === 'sub' ? /字幕/i.test(tags) : /无码/i.test(tags);
}
/* 设置持久化（对齐脚本的 GM_setValue）：hideFailed / multipleNavi / 站点开关 / 偏好
   都写 localStorage，换片与重启后保留；探测走主进程 30 分钟缓存，不受影响 */
const SS_PREFS_KEY = 'jvedio.discovery.streaming.prefs.v1';
const savedPrefs = (() => {
  try {
    const p = JSON.parse(localStorage.getItem(SS_PREFS_KEY) || '{}');
    const disabled: string[] = Array.isArray(p.disabled)
      ? p.disabled.filter((x: any): x is string => typeof x === 'string')
      : [];
    return {
      hideFailed: !!p.hideFailed,
      multipleNavi: p.multipleNavi !== false,
      disabled,
      pref: p.pref === 'sub' || p.pref === 'leak' ? p.pref as 'sub' | 'leak' : 'all' as const,
      /** 片源打开方式：app=程序内独立窗口（默认，失败回退浏览器）；browser=系统浏览器 */
      openMode: p.openMode === 'browser' ? 'browser' as const : 'app' as const,
    };
  } catch {
    return { hideFailed: false, multipleNavi: true, disabled: [] as string[], pref: 'all' as const, openMode: 'app' as const };
  }
})();
const streamingSettings = reactive({ hideFailed: savedPrefs.hideFailed, multipleNavi: savedPrefs.multipleNavi, disabled: savedPrefs.disabled, openMode: savedPrefs.openMode });
streamingPref.value = savedPrefs.pref;
watch(
  [() => streamingSettings.hideFailed, () => streamingSettings.multipleNavi, () => streamingSettings.disabled, streamingPref, () => streamingSettings.openMode],
  () => {
    try {
      localStorage.setItem(SS_PREFS_KEY, JSON.stringify({
        hideFailed: streamingSettings.hideFailed,
        multipleNavi: streamingSettings.multipleNavi,
        disabled: streamingSettings.disabled,
        pref: streamingPref.value,
        openMode: streamingSettings.openMode,
      }));
    } catch { /* 隐私模式等场景写不进去就算了 */ }
  },
  { deep: true },
);
const streamingSiteList = ref<Array<{ name: string; disabledByDefault: boolean; ok: number; fail: number; timeout: number }>>([]);
const sitesLoaded = ref(false);
/** 只认最后一次探测的结果，避免换片/连点时旧响应覆盖新结果 */
let streamingSeq = 0;

/* ---------- 在线片源打开（按设置选择在哪打开，只打开一次） ----------
   openMode=app：主进程开独立观看窗口，加载失败时窗口保留显示 Chromium
   错误页（可重试），**绝不自动跳浏览器**；
   openMode=browser：直接交给系统浏览器。 */
async function openEmbeddedWatch(r: StreamingResult): Promise<void> {
  const target = (r.found ? (r.resultLink || r.url) : r.url).trim();
  if (!target) {
    ElMessage.warning('该站点没有可用链接');
    return;
  }
  if (streamingSettings.openMode === 'browser') {
    openInBrowser(target);
    return;
  }
  if (!hasApi || !api?.onlinewatch?.open) {
    openInBrowser(target);
    return;
  }
  const res = await runAction(
    () => api.onlinewatch.open({ url: target, name: r.name }),
    { label: '打开观看窗口', silent: true },
  );
  // 只有窗口本身没能创建才提示；页面加载失败由窗口内的错误页承载
  if (!res.ok || !res.data?.ok) ElMessage.warning(`「${r.name}」观看窗口打开失败，可在设置里切换为浏览器打开`);
}

/** 「多结果回退搜索页」是纯视图选项，前端即时生效，不必重探 */
function streamingLink(r: StreamingResult): string {
  if (r.found && r.multipleRes && streamingSettings.multipleNavi && r.url) return r.url;
  return r.resultLink || r.url;
}

async function loadStreamingSites(): Promise<void> {
  const r = await runActionData(() => api.discovery.streamingSites(), { silent: true });
  if (r) {
    // 启用的整组在上、未勾选的整组在下（组内保持主进程的 未探测→信誉 顺序），
    // 勾选面板一眼分两段，不用在一串混排里找
    streamingSiteList.value = [...r].sort((a, b) =>
      (streamingSettings.disabled.includes(a.name) ? 1 : 0)
      - (streamingSettings.disabled.includes(b.name) ? 1 : 0));
    // 仅首次用脚本的默认禁用列表初始化，之后用户勾选的偏好保留（不随换片重置）
    if (!streamingSettings.disabled.length) {
      streamingSettings.disabled = r.filter(s => s.disabledByDefault).map(s => s.name);
    }
    sitesLoaded.value = true;
  }
}

async function loadStreaming(force = false, onlyNew = false): Promise<void> {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid) return;
  const seq = ++streamingSeq;
  streaming.loading = true;
  try {
    const r = await runActionData(
      () => api.discovery.probeStreaming({
        vid,
        // 这两个开关只影响展示，统一传 false 让缓存不随开关分裂
        hideFailed: false,
        multipleNavi: false,
        disabled: streamingSettings.disabled,
        // force=true：「重新探测」沿用已成功站点，只重探其余；
        // onlyNew=true：增量扫描（勾选站点用）——已有结果全部沿用，只探新启用的
        force,
        onlyNew,
      }),
      { silent: true },
    );
    if (r && seq === streamingSeq) {
      // 【增量保护】止损轮次可能返回空结果（本轮没有可沿用的）——
      // 保留已有列表，不让一次止损把用户已看到的结果清掉
      if (r.length || !streaming.results.length) streaming.results = r;
      streaming.probed = true;
      streaming.scope = 'full';
    }
  } catch (e: any) {
    console.warn('VideoDetailPanel 在线片源探测失败：', e?.message || e);
  } finally {
    if (seq === streamingSeq) streaming.loading = false;
  }
}

// 手动触发：首次先拉站点清单（拿默认禁用项），再探测
async function ensureSitesThenProbe(force: boolean): Promise<void> {
  if (!sitesLoaded.value) await loadStreamingSites();
  await loadStreaming(force);
}

/** 勾选防抖：快速连选多个站点时合并成一次增量探测 ——
 *  之前每点一次就发一轮探测，后一轮 abort 前一轮，正探着的站点被掐成「已跳过」 */
let toggleDebounce = 0;
/** 批量勾选：all=全部启用 / none=全部禁用 / default=恢复脚本默认名单 */
function batchSites(mode: 'all' | 'none' | 'default'): void {
  const names = streamingSiteList.value.map(s => s.name);
  if (!names.length) return;
  if (mode === 'all') streamingSettings.disabled = [];
  else if (mode === 'none') streamingSettings.disabled = [...names];
  else streamingSettings.disabled = names.filter(n => {
    const s = streamingSiteList.value.find(x => x.name === n);
    return s?.disabledByDefault;
  });
  // 增量探测：新启用的站点补扫，其余沿用本地数据
  if (streaming.probed) void loadStreaming(false, true);
}
function toggleStreamingSite(name: string, v: any): void {
  const has = streamingSettings.disabled.includes(name);
  if (v && has) streamingSettings.disabled = streamingSettings.disabled.filter(n => n !== name);
  else if (!v && !has) streamingSettings.disabled = [...streamingSettings.disabled, name];
  if (streaming.probed) {
    window.clearTimeout(toggleDebounce);
    toggleDebounce = window.setTimeout(() => {
      toggleDebounce = 0;
      // 增量扫描：只探「缓存里没有的站点」（本次勾选的全部新站点），已有结果全部沿用
      void loadStreaming(false, true);
    }, 600);
  }
}

watch(() => payload.value?.detail, () => {
  // 换片：清空上一部片子的结果，再走「缓存回显 → 信誉前 5 自动探测」
  streamingSeq++;
  streaming.results = [];
  streaming.probed = false;
  streaming.loading = false;
  streaming.scope = '';
  const vid = detail.value?.vid || props.item?.vid;
  if (vid) void autoProbeStreaming(vid);
  // 磁力聚合搜索：本地优先（库有数据零网络返回），无数据自动联网搜
  magnetAggSeq++;
  magnetAgg.rows = [];
  magnetAgg.engines = [];
  magnetAgg.searched = false;
  magnetAgg.loading = false;
  magnetAgg.fromLocal = false;
  magnetAgg.searchedAt = 0;
  magnetAgg.activeTab = 'all';
  magnetAgg.showAll = false;
  if (vid) void loadMagnetAgg(false);
});

/**
 * 打开详情的默认探测（用户定义的逻辑）：
 *   主进程 probeStreaming(force=false)：缓存 24h 内 → 直接返回展示（零网络）；
 *   过期或没有 → 自动探测**设置中全部启用站点**（预算按站点数自适应，上限 40s）。
 * 结果按信誉排序展示：有资源 / 无资源 / 连接失败 三组，失败站点不再隐身。
 * 「重新探测」按钮 = force=true 绕过缓存立即全量重探。
 */
async function autoProbeStreaming(vid: string): Promise<void> {
  // 站点名单先就绪：探测范围 = 设置中未勾掉的站点
  if (!sitesLoaded.value) await loadStreamingSites();
  const seq = ++streamingSeq;
  streaming.loading = true;
  const r = await runActionData(
    () => api.discovery.probeStreaming({
      vid,
      disabled: streamingSettings.disabled,
      // 这两个开关只影响展示，统一传 false 让缓存不随开关分裂
      hideFailed: false,
      multipleNavi: false,
    }),
    { silent: true },
  );
  if (seq !== streamingSeq) return;
  if (r && r.length) {
    streaming.results = r;
    streaming.probed = true;
    streaming.scope = 'full';
  }
  streaming.loading = false;
}

/* ---------- 磁力聚合搜索（other-func2 六引擎，在线片源下方） ----------
   结果**入库持久化**：打开详情本地优先（零网络，标识「本地 + 搜索时间」）；
   「重新搜索」联网增量合并入库。引擎 chips 可点击切换：全部（聚合去重）/
   单引擎（该源原始列表）。 */
interface MagnetAggRow {
  title: string; maglink: string; size: string; date: string; src: string;
  files?: string; engine: string; hash: string; updatedAt: number;
}
const magnetAgg = reactive({
  loading: false,
  searched: false,
  rows: [] as MagnetAggRow[],
  engines: [] as Array<{ name: string; status: string; count: number; error?: string }>,
  activeTab: 'all' as string,
  sort: 'sources' as 'sources' | 'size' | 'newest',
  onlyMulti: false,
  fromLocal: false,
  searchedAt: 0,
  showAll: false,
});
let magnetAggSeq = 0;
/** 全部 tab 的聚合视图：按 hash 去重，sources=拥有该哈希的引擎 */
const magnetAggMerged = computed(() => {
  const byHash = new Map<string, MagnetAggRow & { sources: string[] }>();
  for (const r of magnetAgg.rows) {
    const found = byHash.get(r.hash);
    if (found) {
      if (!found.sources.includes(r.engine)) found.sources.push(r.engine);
      if ((!found.title || found.title.startsWith('magnet:?')) && r.title && !r.title.startsWith('magnet:?')) {
        found.title = r.title; found.size = r.size || found.size;
        found.date = r.date || found.date; found.src = r.src || found.src;
      }
    } else {
      byHash.set(r.hash, { ...r, sources: [r.engine] });
    }
  }
  return [...byHash.values()];
});
const magnetEngines = computed(() => magnetAgg.engines);
const magnetAggView = computed(() => {
  // tab 切换：all=聚合视图；单引擎=该源原始行
  let list: Array<MagnetAggRow & { sources?: string[] }> =
    magnetAgg.activeTab === 'all'
      ? magnetAggMerged.value
      : magnetAgg.rows.filter(r => r.engine === magnetAgg.activeTab);
  if (magnetAgg.onlyMulti && magnetAgg.activeTab === 'all') {
    list = list.filter(i => (i.sources?.length || 1) > 1);
  }
  const out = [...list];
  if (magnetAgg.sort === 'size') out.sort((a, b) => magSizeBytes(b.size) - magSizeBytes(a.size));
  else if (magnetAgg.sort === 'newest') out.sort((a, b) => magDateTs(b.date) - magDateTs(a.date));
  return out;
});
const magnetLocalTip = computed(() => {
  if (!magnetAgg.searchedAt) return '';
  const t = new Date(magnetAgg.searchedAt);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${t.getMonth() + 1}-${t.getDate()} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
});
function magSizeBytes(s: string): number {
  const m = String(s || '').match(/([\d.,]+)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)/i);
  if (!m) return 0;
  const u: Record<string, number> = { b: 1, kb: 1024, kib: 1024, mb: 1048576, mib: 1048576, gb: 1073741824, gib: 1073741824, tb: 1099511627776, tib: 1099511627776 };
  return Number(m[1].replace(/,/g, '')) * (u[m[2].toLowerCase()] || 1);
}
function magDateTs(s: string): number {
  const m = String(s || '').match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
}
function onMagnetProgress(ev: any): void {
  const vid = detail.value?.vid || props.item?.vid;
  if (!ev || !vid || String(ev.vid || '').toLowerCase() !== String(vid).toLowerCase()) return;
  if (!Array.isArray(magnetAgg.engines)) return;
  const eng = magnetAgg.engines.find(e => e.name === ev.engine);
  if (eng && ev.status && ev.status !== 'start') {
    eng.status = ev.status;
    eng.count = ev.count ?? eng.count;
    eng.error = ev.error;
  }
}
/** 播放正片：解析 MissAV 正片流 → mpv 拉流播放（带 Referer/Origin 头） */
const fullVideoLoading = ref(false);
async function playFullVideo(): Promise<void> {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid || !hasApi || !api?.discovery?.fullVideoResolve) {
    ElMessage.warning('当前环境不支持正片播放');
    return;
  }
  fullVideoLoading.value = true;
  try {
    const r = await runActionData(
      () => api.discovery.fullVideoResolve({ vid }),
      { label: '正片解析', silent: true },
    );
    const d = (r as any)?.url ? r : null;
    if (!d?.url) {
      ElMessage.warning(String((r as any)?.error || 'MissAV 暂无该番号的可播放正片'));
      return;
    }
    // 交给 mpv：正片 URL 当 path（进度/播放记录 keyed by URL），带拉流头
    const okLoad = await runActionData(
      () => api.mpv.load({
        path: d.url,
        headers: d.headers,
        dataId: detail.value?.dataId ? Number(detail.value.dataId) : undefined,
      }),
      { label: '播放正片', silent: true },
    );
    if (okLoad) {
      ElMessage.success('正片已加载到播放器');
      emit('close');
    } else {
      ElMessage.warning('播放器加载正片失败（mpv 未运行或流不可达）');
    }
  } catch (e: any) {
    ElMessage.warning(String(e?.message || e || '正片解析失败'));
  } finally {
    fullVideoLoading.value = false;
  }
}
async function loadMagnetAgg(force = false): Promise<void> {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid || !hasApi || !api?.discovery?.magnetSearch) return;
  const seq = ++magnetAggSeq;
  magnetAgg.loading = true;
  try {
    const r = await runActionData(
      () => api.discovery.magnetSearch({ vid, force }),
      { label: '磁力聚合搜索', silent: true },
    );
    if (r && seq === magnetAggSeq) {
      magnetAgg.engines = r.engines || [];
      magnetAgg.rows = r.rows || [];
      magnetAgg.fromLocal = !!r.fromLocal;
      magnetAgg.searchedAt = r.searchedAt || 0;
      magnetAgg.searched = true;
      magnetAgg.activeTab = 'all';
      magnetAgg.showAll = false;
    }
  } catch (e: any) {
    console.warn('磁力聚合搜索失败：', e?.message || e);
  } finally {
    if (seq === magnetAggSeq) magnetAgg.loading = false;
  }
}

/* ---------- T3 下载封面 ---------- */
const coverDownloading = ref(false);
async function onDownloadCover(): Promise<void> {
  const d = detail.value;
  const remote = d?.coverUrl || d?.coverFallbackUrl;
  if (!remote) {
    ElMessage.info('当前没有可下载的远程封面地址');
    return;
  }
  coverDownloading.value = true;
  try {
    // runActionData 直接拿 boolean（失败为 undefined）；此前用 runAction 却 if(ok)，
    // 而 runAction 返回的是 {ok,data} 对象，恒为真 → 失败也会误报「已加入下载」。
    const ok = await runActionData<boolean>(
      () => api.download.image({ url: remote, vid: d?.vid || props.item?.vid }),
      { label: '下载封面' },
    );
    if (ok) ElMessage.success('封面已加入下载');
  } finally {
    coverDownloading.value = false;
  }
}

/* ---------- T1b 预告片：逐行还原 other-func.js 的 TrailerResolver + 播放器 ----------
   脚本真实链路（2026-11-05 还原，勿再自行设计）：
     get() → fromJavxyCcCd()（主站优先 / 8s 超时 / 结构化 result）
     → showTrailerOverlay({url,type,source,qualities,quality,urls,javxySource,fallbackResolver})
     → initTrailerVideo() → isHlsSource() ? attachM3u8Src() : attachMp4Src()
     → attachM3u8Src()：new Hls({loader:GMHlsLoader, ...LoadPolicy}) + loadSource + attachMedia
       （hls.js 通过 MediaSource 把 video.src 变成用户看到的 blob:https://…）
     → 播放失败 handlePlaybackFailure()：先切 urls 备用线路，再 fallbackResolver
       重新查询 skip=DMM&source=JavTrailers,JavDB（并把 DMM 标记 30 分钟跳过）
   Electron 等价：GM_xmlhttpRequest → TrailerHlsLoader（渲染层 fetch 优先，
   失败回退主进程 discovery:trailerFetch，同样不受同源策略限制）。
   <video> 元素在弹层里只创建一次、切源复用，避免 Vue v-if/key 把 blob src 覆盖。
   ------------------------------------------------------------------ */

interface TrailerPlaybackResult {
  url: string; source: string; javxySource: string; type: 'hls' | 'video';
  qualities: Record<string, string>; quality: string | null; urls: string[];
  directUrl: string; proxied: boolean; requiresJP: boolean;
  fallbackSources: string[]; requestID: string; endpoint: string;
}
interface TrailerAttempt { url: string; reason: string }
interface TrailerState {
  open: boolean;
  title: string;
  loading: boolean;
  loadingText: string;
  error: string;
  playing: boolean;
  result: TrailerPlaybackResult | null;
  /** 当前尝试的播放地址（脚本 F） */
  url: string;
  type: 'hls' | 'video';
  source: string;
  javxySource: string;
  qualities: Record<string, string>;
  quality: string | null;
  /** 备用画质 / 线路（脚本 Ae） */
  urls: string[];
  urlIndex: number;
  currentUrl: string;
  playableUrl: string;
  endpoint: string;
  gen: number;
  status: Record<number, 'ok' | 'fail' | ''>;
  showSources: boolean;
  attempts: TrailerAttempt[];
  diagnostics: string[];
  /** 已播放失败的来源名（脚本 he），回落查询时作为 skip 传给主进程 */
  failedSources: string[];
  statusText: string;
  startedAt: number;
  force: boolean;
  /** 本次结果来自「上次播放成功」记忆，未重新查询 */
  fromSuccess: boolean;
  /** 记忆里的原始地址（切过线路后仍要拿它去精确清除记忆） */
  memoryUrl: string;
  /** 【修复3】记忆来源的 javxySource：记忆地址失效重查时带它做 source 偏好，
   *  直接拿同源的新签名地址，而不是盲目换源从零开始 */
  memorySource: string;
  /** 【修复2】本次结果来源在其他影片上成功过（主进程判定）：
   *  播放失败时对它至少校验 3 次才允许弃用 */
  trustedSource: string;
  /** 【修复2】信任源同源重查计数（本窗口内），key=javxySource */
  sourceVerify: Record<string, number>;
  /** 【最小化】浮层缩成右下角小条：解析/播放后台继续，主页面可操作 */
  minimized: boolean;
}
function initialTrailer(): TrailerState {
  return {
    open: false, title: '预告片', loading: false, loadingText: '', error: '',
    playing: false, result: null, url: '', type: 'video', source: '', javxySource: '',
    qualities: {}, quality: null, urls: [], urlIndex: 0, currentUrl: '',
    playableUrl: '', endpoint: '', gen: 0, status: {},
    // 默认收起：备用线路列表展开会把舞台压成中间一小块
    showSources: false,
  /** 【最小化】预告片浮层缩成右下角小条：解析/播放后台继续，主页面可操作 */
  minimized: false,
    attempts: [], diagnostics: [], failedSources: [], statusText: '',
    startedAt: 0, force: false, fromSuccess: false, memoryUrl: '',
    memorySource: '', trustedSource: '', sourceVerify: {},
  };
}

function createLoaderStats(): any {
  return {
    aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0,
    trequest: 0, tfirst: 0, tload: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

/** 脚本 GMHlsLoader 的 Electron 版：先走渲染层 fetch（webSecurity:false 已放开
 *  同源策略），失败再走主进程 net 请求，等价 GM_xmlhttpRequest 的跨域能力。 */
class TrailerHlsLoader {
  config: any;
  context: any = null;
  callbacks: any = null;
  stats: any;
  requestId = 0;
  private controller: AbortController | null = null;

  constructor(config: any) { this.config = config; this.stats = createLoaderStats(); }
  destroy(): void { this.abort(); }
  abort(): void {
    if (this.stats) this.stats.aborted = true;
    this.requestId += 1;
    try { this.controller?.abort(); } catch { /* ignore */ }
    this.controller = null;
  }
  load(context: any, cfg: any, callbacks: any): void {
    const id = ++this.requestId;
    this.context = context;
    this.callbacks = callbacks;
    const url = String(context?.url || '');
    // hls.js 1.7 的 LoaderContext 有 responseType / type；分片也可能是无扩展名的 URL，
    // 所以三种判据并用，避免把二进制分片当文本读。
    const binary = context?.responseType === 'arraybuffer'
      || context?.type === 'media-fragment' || context?.type === 'key'
      || /\.(?:ts|m4s|mp4|key)(?:[?#]|$)/i.test(url);
    const stats = this.stats = createLoaderStats();
    stats.retry = Number(cfg?.retryCount ?? cfg?.retry ?? 0);
    const t0 = performance.now();
    stats.trequest = t0; stats.tfirst = t0; stats.tload = t0; stats.loading.start = t0;
    const isCurrent = (): boolean => id === this.requestId && !stats.aborted;
    const timeoutMs = Number(cfg?.maxLoadTimeMs ?? cfg?.timeout) || 20_000;
    const headers: Record<string, string> = {
      Accept: binary ? '*/*' : 'application/vnd.apple.mpegurl, application/x-mpegURL, */*',
      ...(context?.headers || {}),
    };
    const ctrl = this.controller = new AbortController();
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
    const finish = (r: { status: number; data: ArrayBuffer | string; finalUrl: string } | null, err?: string): void => {
      window.clearTimeout(timer);
      if (!isCurrent()) return;
      stats.tload = performance.now();
      stats.loading.end = stats.tload;
      if (!r) {
        if (timedOut) callbacks.onTimeout?.(stats, context, null);
        else callbacks.onError?.({ code: 0, text: err || 'network error', url }, context, null, stats);
        return;
      }
      const details = { code: r.status, text: '', url: r.finalUrl };
      if (r.status < 200 || r.status >= 300) {
        callbacks.onError?.(details, context, null, stats);
        return;
      }
      stats.loaded = typeof r.data === 'string' ? r.data.length : r.data.byteLength;
      stats.total = stats.loaded;
      stats.loading.first = stats.loading.first || stats.tload;
      callbacks.onSuccess?.({ data: r.data, url: r.finalUrl }, stats, context, details);
    };
    void fetch(url, { method: 'GET', headers, signal: ctrl.signal })
      .then(async res => {
        const data = binary ? await res.arrayBuffer() : await res.text();
        finish({ status: res.status, data, finalUrl: res.url || url });
      })
      .catch(async (e: any) => {
        if (!isCurrent()) return;
        if (timedOut) { finish(null); return; }
        try {
          const rr = await runActionData(
            () => api.discovery.trailerFetch({
              url, binary, timeout: Math.ceil(timeoutMs / 1000), headers,
            }),
            { label: 'HLS 分片', silent: true },
          );
          if (!rr?.ok) { finish(null, rr?.error || '主进程请求失败'); return; }
          const data: ArrayBuffer | string = binary
            ? (rr.bytes ? new Uint8Array(rr.bytes).buffer : new ArrayBuffer(0))
            : String(rr.text || '');
          finish({ status: rr.status || 200, data, finalUrl: rr.url || url });
        } catch (err: any) {
          finish(null, String(err?.message || err || e));
        }
      });
  }
}

/** 脚本 Hls 构造里三套 LoadPolicy 的共同形状 */
function hlsLoadPolicy(firstByteMs: number, maxLoadMs: number): any {
  return {
    maxTimeToFirstByteMs: firstByteMs, maxLoadTimeMs: maxLoadMs,
    timeoutRetry: { maxNumRetry: 1, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: { maxNumRetry: 1, retryDelayMs: 300, maxRetryDelayMs: 1000, backoff: 'linear' },
  };
}

const QUALITY_TEXT: Record<string, string> = {
  '4k': '4K', hhb: '1080P', '1080p': '1080P', hmb: '720P', '720p': '720P',
  mhb: '576P', '540p': '540P', mmb: '432P', '480p': '480P', '396p': '396P',
  dmb_w: '360P', dmb: '360P', '360p': '360P', dm_w: '288P', dm: '288P',
  sm_w: '240P', sm: '240P', '240p': '240P',
};
const TRAILER_TOTAL_BUDGET_MS = 90_000;
const trailer = reactive<TrailerState>(initialTrailer());
const trailerVideoEl = ref<HTMLVideoElement | null>(null);
const dlMap = ref<Record<string, boolean>>({});

/** 入口只要有番号就显示，不依赖评论区碰巧贴了 mp4 */
const hasTrailerEntry = computed(() => !!(detail.value?.vid || props.item?.vid));
function isHlsUrl(url: string): boolean {
  // 脚本 We(Se) = /\.m3u8/.test(Se) || V === 'hls'：type 是「本次来源」的全局属性，
  // 所以只要 result.type='hls'，该来源的所有备用线路都按 HLS 处理。
  return trailer.type === 'hls' || /\.m3u8(?:[?#]|$)/i.test(String(url || ''));
}
const currentIsHls = computed(() => isHlsUrl(trailer.url));
const qualityOptions = computed(() => Object.keys(trailer.qualities)
  .filter(k => !!trailer.qualities[k])
  .map(k => ({ key: k, label: QUALITY_TEXT[k.toLowerCase()] || k.toUpperCase() })));
const trailerState = computed(() => {
  if (trailer.error) return 'error' as const;
  if (trailer.playing) return 'ok' as const;
  if (trailer.loading) return 'loading' as const;
  return 'trying' as const;
});
const trailerStateText = computed(() => ({
  loading: '解析源中', trying: '加载中', ok: '可播放', error: '播放失败',
} as Record<string, string>)[trailerState.value]);

function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}${u.search ? '?…' : ''}`;
  } catch { return url; }
}
function lineLabel(url: string): string {
  const hit = Object.entries(trailer.qualities).find(([, v]) => v === url);
  return hit ? QUALITY_TEXT[hit[0].toLowerCase()] || hit[0].toUpperCase() : '备用线路';
}
function sourceStatus(i: number): 'ok' | 'fail' | '' { return trailer.status[i] || ''; }
function sourceStatusText(i: number): string {
  if (trailer.playableUrl && trailer.urls[i] === trailer.playableUrl) return '可播放';
  if (sourceStatus(i) === 'fail') return '失败';
  if (i === trailer.urlIndex && !trailer.error && !trailer.loading) return '尝试中';
  return '待尝试';
}
function trailerVid(): string {
  return String(detail.value?.vid || props.item?.vid || '').trim();
}
function trailerLinks(): Array<{ url: string; kind: string }> {
  return (detail.value?.links || []).map(l => ({ url: l.url, kind: l.kind }));
}

let trailerGuard: number | undefined;
let trailerGen = 0;
let hlsInstance: any = null;
let hlsRetryCount = 0;
let hlsMediaRecovered = false;
let hlsActivity = false;
/** 守护超时后若仍在收数据，最多再续 3 轮，避免「进度条都出来了却直接判全失败」 */
let guardExtensions = 0;
let fallbackInFlight = false;
/** 成功源已回报过，避免 timeupdate 每帧都发 IPC */
let successReported = false;
/** 切源瞬间 removeAttribute('src') / hls.destroy() 会让媒体元素抛伪 error，短暂忽略 */
let muteVideoErrorUntil = 0;
function clearTrailerGuard(): void {
  if (trailerGuard !== undefined) { window.clearTimeout(trailerGuard); trailerGuard = undefined; }
}
/** 切源 / 关闭 / 卸载时销毁 hls.js，避免旧实例继续拉分片拖死网络 */
function destroyHls(): void {
  if (!hlsInstance) return;
  try { hlsInstance.destroy(); } catch { /* ignore */ }
  hlsInstance = null;
}
/** 只处理当前这一代 <video> 的事件，避免切源后旧元素回调误触发 */
function isCurrentVideo(e: Event): boolean {
  const el = e.currentTarget as HTMLVideoElement | null;
  return !!el && el.dataset.gen === String(trailer.gen);
}
function markTrailerFail(url: string, reason: string): void {
  const i = trailer.urls.indexOf(url);
  if (i >= 0) trailer.status[i] = 'fail';
  trailer.attempts.push({ url, reason });
  trailer.diagnostics.push(`${shortUrl(url)}：${reason}`);
}
function trailerFail(message: string): void {
  clearTrailerGuard();
  destroyHls();
  muteVideoErrorUntil = Date.now() + 800;
  try { trailerVideoEl.value?.pause(); } catch { /* ignore */ }
  trailer.loading = false;
  trailer.url = '';
  trailer.error = message;
}

/** 脚本 useResultSource(we)：把一次解析结果装进播放器状态 */
function applyResult(r: TrailerPlaybackResult): void {
  trailer.result = r;
  trailer.url = r.url;
  trailer.currentUrl = r.url;
  trailer.type = r.type;
  trailer.source = r.source;
  trailer.javxySource = r.javxySource;
  trailer.qualities = { ...(r.qualities || {}) };
  trailer.quality = r.quality;
  trailer.urls = Array.from(new Set((r.urls || []).filter(Boolean)));
  if (!trailer.urls.includes(r.url)) trailer.urls.unshift(r.url);
  trailer.urlIndex = Math.max(0, trailer.urls.indexOf(r.url));
  trailer.endpoint = r.endpoint;
  trailer.gen = ++trailerGen;
  trailer.playing = false;
  trailer.playableUrl = '';
  trailer.error = '';
  trailer.status = {};
  trailer.statusText = '';
  // 回落得到的 result 不是「记忆源」；openTrailer 会在首次结果后按需改回 true
  trailer.fromSuccess = false;
  trailer.memoryUrl = '';
  // 新结果取代旧记忆上下文；memorySource 只在 openTrailer 的记忆命中分支重新赋值
  trailer.memorySource = '';
}

async function openTrailer(force = false): Promise<void> {
  clearTrailerGuard();
  destroyHls();
  trailerGen++;
  fallbackInFlight = false;
  guardExtensions = 0;
  successReported = false;
  Object.assign(trailer, initialTrailer(), {
    open: true,
    force,
    gen: trailerGen,
    startedAt: Date.now(),
    loading: true,
    minimized: false,
    loadingText: '正在解析预告片来源（Javxy 主站 → Worker）…',
    title: `${trailerVid()} 预告片`.trim(),
  });
  const gen = trailer.gen;
  const vid = trailerVid();
  if (!vid) {
    trailer.loading = false;
    trailer.error = '没有番号，无法解析预告片';
    return;
  }
  const r = await runActionData(
    () => api.discovery.trailerSources({ vid, links: trailerLinks(), force }),
    { label: '预告片取源', silent: true },
  );
  if (gen !== trailer.gen || !trailer.open) return;
  trailer.loading = false;
  if (!r) { trailer.error = '预告片取源失败（主进程无响应）'; return; }
  trailer.diagnostics = r.diagnostics || [];
  if (!r.result) {
    trailer.error = '该番号暂时没有可用的预告片来源（各线路诊断见下方）';
    return;
  }
  applyResult(r.result);
  trailer.fromSuccess = !!r.fromSuccess;
  trailer.memoryUrl = r.fromSuccess ? r.result.url : '';
  // 【修复3】记住记忆来源：地址失效重查时按同源优先拿新签名地址，不再盲目换源
  trailer.memorySource = r.fromSuccess ? (r.result.javxySource || '') : '';
  // 【修复2】信任源：其他影片验证可播的来源，播放失败时至少校验 3 次才弃用
  trailer.trustedSource = r.trustedSource || '';
  await nextTick();
  // 注意：applyResult() 会推进 gen，这里不能用打开时记下的旧 gen 比较，否则恒返回
  if (!trailer.open) return;
  await attachVideoSrc(trailer.url);
}

/**
 * 脚本 attachM3u8Src(va)：hls.js 通过 MediaSource 把 <video>.src 变成 blob:URL，
 * 这正是网页脚本成功播放时 video 标签的状态。构造参数逐项对齐 other-func.js。
 */
async function attachM3u8Src(url: string, gen: number, el: HTMLVideoElement): Promise<void> {
  let Hls: any;
  try {
    const mod = await import('hls.js');
    Hls = mod.default;
  } catch (e: any) {
    if (gen !== trailer.gen) return;
    markTrailerFail(url, `hls.js 加载失败：${e?.message || e}`);
    await handlePlaybackFailure();
    return;
  }
  if (gen !== trailer.gen || !trailer.open) return;
  if (!Hls?.isSupported?.()) {
    // 脚本 tryNativeHlsFallback：原生 HLS 能力（Chromium 一般没有）
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = url;
      void el.play().catch(() => { /* 交给 controls 手动播放 */ });
      return;
    }
    markTrailerFail(url, '当前环境不支持 HLS(MediaSource)');
    await handlePlaybackFailure();
    return;
  }
  const hls = new Hls({
    enableWorker: false,
    lowLatencyMode: false,
    loader: TrailerHlsLoader as any,
    autoStartLoad: true,
    startPosition: 0,
    startFragPrefetch: true,
    capLevelToPlayerSize: true,
    testBandwidth: false,
    preferManagedMediaSource: false,
    maxBufferLength: 12,
    maxMaxBufferLength: 24,
    backBufferLength: 30,
    maxBufferHole: .5,
    nudgeOffset: .1,
    manifestLoadPolicy: { default: hlsLoadPolicy(5000, 10000) },
    playlistLoadPolicy: { default: hlsLoadPolicy(5000, 10000) },
    fragLoadPolicy: { default: hlsLoadPolicy(5000, 15000) },
    appendErrorMaxRetry: 3,
    appendTimeout: 8000,
    abrSwitchInterval: 2,
    errorPenaltyExpireMs: 10000,
    abrEwmaFastLive: 3,
    abrEwmaSlowLive: 9,
  });
  hlsInstance = hls;
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    if (gen !== trailer.gen) return;
    trailer.statusText = 'HLS 清单已解析，正在加载首片…';
    try { hls.startLoad(0); } catch { /* ignore */ }
    void el.play().catch(() => { /* 无用户手势时由 controls 手动播放 */ });
  });
  const markActivity = (): void => {
    if (gen !== trailer.gen) return;
    hlsActivity = true;
    hlsRetryCount = 0;
    scheduleGuard(gen);
  };
  [Hls.Events.FRAG_LOAD_PROGRESS, Hls.Events.FRAG_LOADED, Hls.Events.FRAG_BUFFERED]
    .forEach(ev => { if (ev) hls.on(ev, markActivity); });
  hls.on(Hls.Events.ERROR, (_evt: any, data: any) => {
    if (gen !== trailer.gen || !trailer.open || !data?.fatal) return;
    const fragError = data.type === Hls.ErrorTypes.NETWORK_ERROR
      && (data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR
        || String(data.details || '').includes('fragLoad'));
    if (fragError && hlsRetryCount < 2) {
      hlsRetryCount += 1;
      trailer.statusText = `分片加载失败，正在重试 (${hlsRetryCount}/2)…`;
      try {
        hls.stopLoad();
        window.setTimeout(() => {
          if (gen !== trailer.gen) return;
          try { hls.startLoad(-1); void el.play().catch(() => {}); } catch { /* ignore */ }
          scheduleGuard(gen);
        }, hlsRetryCount * 1000);
      } catch { /* ignore */ }
      return;
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRecovered) {
      hlsMediaRecovered = true;
      try {
        hls.recoverMediaError();
        hls.startLoad(-1);
        void el.play().catch(() => {});
        scheduleGuard(gen);
        return;
      } catch { /* 落到切源 */ }
    }
    clearTrailerGuard();
    markTrailerFail(url, `HLS 加载失败（${data.type} / ${data.details || '未知原因'}）`);
    void handlePlaybackFailure();
  });
  try {
    hls.loadSource(url);
    hls.attachMedia(el);
  } catch (e: any) {
    if (gen !== trailer.gen) return;
    markTrailerFail(url, `hls.js 初始化失败：${e?.message || e}`);
    await handlePlaybackFailure();
  }
}

/** 脚本 attachVideoSrc(Ca) + initTrailerVideo(ut)：MP4 原生 src / HLS 挂 hls.js */
async function attachVideoSrc(url: string): Promise<void> {
  if (!trailer.open || !url) return;
  clearTrailerGuard();
  destroyHls();
  const gen = ++trailerGen;
  trailer.gen = gen;
  trailer.url = url;
  trailer.currentUrl = url;
  trailer.playing = false;
  trailer.error = '';
  trailer.statusText = `正在加载线路 ${trailer.urlIndex + 1}/${trailer.urls.length}（${isHlsUrl(url) ? 'HLS' : 'MP4'}）…`;
  hlsRetryCount = 0;
  hlsMediaRecovered = false;
  hlsActivity = false;
  guardExtensions = 0;
  successReported = false;
  const el = trailerVideoEl.value;
  if (!el) return;
  // 命令式同步写入：Vue 的 :data-gen patch 是异步的，若等它，紧随其后的
  // loadeddata/error 会拿到旧 gen，被 isCurrentVideo 全部误过滤掉 → 永远判不了起播。
  el.dataset.gen = String(gen);
  muteVideoErrorUntil = Date.now() + 400;
  try { el.removeAttribute('src'); } catch { /* ignore */ }
  if (isHlsUrl(url)) await attachM3u8Src(url, gen, el);
  else {
    el.src = url;
    void el.play().catch(() => { /* 交给 controls 手动播放 */ });
  }
  scheduleGuard(gen);
}

/** 画面是否已经有真实数据；有数据就绝不能判「全失败」 */
function videoHasPicture(el: HTMLVideoElement | null): boolean {
  // 必须确认当前这一路确实挂了 src：复用同一个 <video> 时，切源瞬间的
  // readyState/buffered 可能还残留上一个源的数据，不能据此判「新源可播」。
  if (!el || !(el.currentSrc || el.src)) return false;
  if (el.readyState >= 2 || (el.currentTime || 0) > 0) return true;
  try {
    return el.buffered.length > 0 && el.buffered.end(el.buffered.length - 1) > 0;
  } catch { return false; }
}
/** 脚本 schedulePlaybackGuard(je)：HLS 有分片活动给 6s，否则 12s；MP4 给 8s */
function scheduleGuard(gen: number): void {
  clearTrailerGuard();
  const wait = isHlsUrl(trailer.url) ? (hlsActivity ? 6_000 : 12_000) : 8_000;
  trailerGuard = window.setTimeout(() => {
    if (gen !== trailer.gen || trailer.playing || !trailer.open || fallbackInFlight) return;
    // ① 已经有画面/缓冲：直接判可播，别再折腾切源
    if (videoHasPicture(trailerVideoEl.value)) { markPlaybackReady(gen); return; }
    // ② 期间仍在收到分片/进度数据：续一轮守护，而不是立刻弹「全失败」
    if (guardExtensions < 3 && hlsActivity) {
      guardExtensions += 1;
      hlsActivity = false;
      trailer.statusText = `仍在加载数据，继续等待（第 ${guardExtensions}/3 次延长）…`;
      scheduleGuard(gen);
      return;
    }
    markTrailerFail(trailer.currentUrl, `${Math.round(wait / 1000)} 秒内未加载出画面`);
    void handlePlaybackFailure();
  }, wait);
}

/** 重查结果：applied=已换新源重挂；empty=没拿到新地址（可继续降级）；error=已 trailerFail 收尾 */
type RequeryOutcome = 'applied' | 'empty' | 'error';

/**
 * 【修复2/3】统一重查入口：
 *   - staleUrl → 主进程清记忆，带 source=记忆来源重查：直接拿同源新签名地址
 *   - source   → 信任源同源重查（拿新地址），或 skip 换源
 * isFallback 判定在主进程按 skip/playbackFallback 区分，带 source 偏好仍是首查语义（读写缓存）。
 */
async function requeryTrailerSources(req: {
  staleUrl?: string;
  source?: string[];
  skip?: string[];
  label: string;
  loadingText: string;
}): Promise<RequeryOutcome> {
  const isSkipQuery = !!req.skip?.length;
  fallbackInFlight = true;
  trailer.loading = true;
  trailer.loadingText = req.loadingText;
  try {
    const r = await runActionData(
      () => api.discovery.trailerSources({
        vid: trailerVid(),
        links: trailerLinks(),
        force: (req.staleUrl || req.source?.length) ? true : undefined,
        staleUrl: req.staleUrl,
        source: req.source,
        skip: req.skip,
        playbackFallback: isSkipQuery || undefined,
        requestID: isSkipQuery ? trailer.result?.requestID : undefined,
      }),
      { label: req.label, silent: true },
    );
    if (!trailer.open) return 'error';
    trailer.diagnostics.push(...(r?.diagnostics || []));
    if (r?.result && r.result.url !== trailer.currentUrl) {
      applyResult(r.result);
      // 新结果带主进程的最新信任源判定（重查后来源可能已变）
      trailer.trustedSource = r.trustedSource || '';
      trailer.statusText = `已切换到 ${r.result.source}`;
      await nextTick();
      if (!trailer.open) return 'error';
      await attachVideoSrc(trailer.url);
      return 'applied';
    }
    return 'empty';
  } catch (e: any) {
    trailerFail(`${req.label}失败：${e?.message || e}`);
    return 'error';
  } finally {
    fallbackInFlight = false;
    if (trailer.open) trailer.loading = false;
  }
}

/**
 * 脚本 handlePlaybackFailure(Ee) 的失败处理，四级降级：
 *   ① 非 JavTrailers 来源 → 先在本来源的 urls 里切备用画质/线路
 *   ② 【修复3】记忆地址失效 → 按「记忆来源」同源重查（签名过期是常态，
 *      一次通常就恢复；URL 失效 ≠ 源失效，不计源级失败）
 *   ③ 【修复2】信任源（其他影片成功过的源）→ 同源重查校验，至少 3 次才允许弃用
 *   ④ 都不行才换源：先向主进程回报源级失败，再带 skip 重新查询
 */
async function handlePlaybackFailure(): Promise<void> {
  if (!trailer.open || fallbackInFlight) return;
  clearTrailerGuard();
  // 最后一刻画面其实已经出来了：别误杀，直接判可播
  if (videoHasPicture(trailerVideoEl.value) && !trailer.error) {
    markPlaybackReady(trailer.gen);
    return;
  }
  destroyHls();
  if (Date.now() - trailer.startedAt > TRAILER_TOTAL_BUDGET_MS) {
    trailerFail(`已尝试 ${trailer.attempts.length} 次、耗时超过 90 秒，停止尝试`);
    return;
  }
  // ① 本来源剩下的备用画质 / 线路先试完（JavTrailers 也一样，别一失败就换来源）
  const next = trailer.urlIndex + 1;
  if (next < trailer.urls.length && sourceStatus(next) !== 'fail') {
    trailer.urlIndex = next;
    trailer.statusText = `当前线路加载失败，正在切换备用线路 ${next + 1}/${trailer.urls.length}…`;
    await attachVideoSrc(trailer.urls[next]);
    return;
  }
  // ② 记忆源失效：用「记忆里的原始地址」精确清除（切过备用线路后 currentUrl
  //    已不是记忆地址，不能拿它去比对），并按同源优先重新查询拿新签名地址
  const staleUrl = trailer.memoryUrl || undefined;
  if (staleUrl) {
    trailer.memoryUrl = '';
    trailer.fromSuccess = false;
    const same = trailer.memorySource || undefined;
    const out = await requeryTrailerSources({
      staleUrl,
      source: same ? [same] : undefined,
      label: '记忆源重查',
      loadingText: '记住的地址已失效，正在按同源优先重新查询…',
    });
    if (out !== 'empty') return;
    // 同源重查也没拿到新地址 → 继续走信任源校验（memorySource 保留，trustedSource 就是它）
  }
  // ③ 【修复2】信任源校验：其他影片验证可播的来源，失败重查最多 3 次才算它失败，
  //    防止偶发网络抖动/临时签名问题直接弃掉好源。每轮校验重置总预算，
  //    否则 90s 会在备用线路阶段耗尽，3 次校验形同虚设。
  const cur = trailer.javxySource;
  if (cur && cur === trailer.trustedSource && (trailer.sourceVerify[cur] || 0) < 3) {
    trailer.sourceVerify[cur] = (trailer.sourceVerify[cur] || 0) + 1;
    const n = trailer.sourceVerify[cur];
    trailer.startedAt = Date.now();
    const out = await requeryTrailerSources({
      source: [cur],
      label: '信任源校验',
      loadingText: `${cur} 在其他影片验证过可播，重新校验（${n}/3）…`,
    });
    if (out !== 'empty') return;
  }
  // ④ 真正换源：先对弃用源记一次源级失败（之后取源不再优先它），再 skip 重查
  const failed = Array.from(new Set(
    [...trailer.failedSources, trailer.javxySource].filter(Boolean),
  ));
  trailer.failedSources = failed;
  if (cur) {
    void runActionData(
      () => api.discovery.trailerSuccess({ vid: trailerVid(), sourceFail: cur }),
      { label: '记录来源失败', silent: true },
    );
  }
  const out = await requeryTrailerSources({
    skip: failed,
    label: '预告片备用来源',
    loadingText: `正在切换备用来源（已失败：${failed.join(', ') || '未知'}）…`,
  });
  if (out !== 'empty') return;
  trailerFail('已尝试所有备用线路与备用来源，均无法播放（逐次原因见下方）');
}

/** 手动点备用线路：从该线路重新尝试（重置总预算） */
async function switchTrailerLine(index: number): Promise<void> {
  if (!trailer.open || index < 0 || index >= trailer.urls.length) return;
  trailer.error = '';
  trailer.startedAt = Date.now();
  trailer.urlIndex = index;
  await attachVideoSrc(trailer.urls[index]);
}
/** 画质下拉：脚本 trailer-quality-select，切换时重新挂载同一画质源 */
async function onQualityChange(key: string): Promise<void> {
  const url = trailer.qualities[key];
  if (!url || !trailer.open) return;
  trailer.error = '';
  trailer.startedAt = Date.now();
  const i = trailer.urls.indexOf(url);
  if (i >= 0) trailer.urlIndex = i;
  else { trailer.urls.unshift(url); trailer.urlIndex = 0; }
  await attachVideoSrc(url);
}

/** 起播成功后把「实际可播地址 + 结构化结果」回报主进程，落盘供下次零请求复用 */
function rememberTrailerSuccess(): void {
  if (successReported || !trailer.result || !trailer.playableUrl) return;
  successReported = true;
  // 本源刚被验证可播：之后失败降级按信任源处理（同源重查 3 次才弃用）
  if (trailer.javxySource) trailer.trustedSource = trailer.javxySource;
  void runActionData(
    () => api.discovery.trailerSuccess({
      vid: trailerVid(),
      url: trailer.playableUrl,
      result: trailer.result as TrailerPlaybackResult,
    }),
    { label: '记录成功源', silent: true },
  );
}
/** 脚本 markPlaybackReady(Fe)：loadedmetadata / loadeddata / canplay / playing / timeupdate>0.15 都算起播 */
function markPlaybackReady(gen: number): void {
  if (gen !== trailer.gen || trailer.playing || !trailer.open) return;
  clearTrailerGuard();
  trailer.playing = true;
  trailer.playableUrl = trailer.currentUrl;
  trailer.status[trailer.urlIndex] = 'ok';
  trailer.statusText = '';
  trailer.error = '';
  trailer.loading = false;
  rememberTrailerSuccess();
}
function onTrailerLoaded(e: Event): void {
  if (!isCurrentVideo(e) || !trailer.url) return;
  markPlaybackReady(trailer.gen);
}
function onTrailerPlaying(e: Event): void {
  if (!isCurrentVideo(e) || !trailer.url) return;
  markPlaybackReady(trailer.gen);
}
/** 有数据到达就续守护：HLS 拉分片慢、或用户还没点播放时，别把「正在加载」判成失败 */
function onTrailerProgress(e: Event): void {
  if (!trailer.open || trailer.playing || !trailer.url || !isCurrentVideo(e)) return;
  hlsActivity = true;
  scheduleGuard(trailer.gen);
}
/** MSE(HLS) 下原生 loop 常常不生效，播到末尾手动回到开头并恢复拉流 */
function restartTrailer(el: HTMLVideoElement): void {
  try {
    // MSE(HLS) 播到结尾后 hls.js 常停在 ended 状态，loop 属性拉不回来；
    // 显式回到 0 并重新起载，避免画面卡在原生转圈样式。
    if (hlsInstance) {
      try { hlsInstance.startLoad(0); } catch { /* ignore */ }
    }
    el.currentTime = 0;
    void el.play().catch(() => { /* 交给 controls 手动播放 */ });
  } catch { /* ignore */ }
}
function onTrailerTimeUpdate(e: Event): void {
  const el = e.currentTarget as HTMLVideoElement | null;
  if (!isCurrentVideo(e) || !trailer.url || !el) return;
  const t = el.currentTime || 0;
  const d = el.duration || 0;
  if (d > 0 && Number.isFinite(d) && t >= d - 0.35) { restartTrailer(el); return; }
  if (t > .15) markPlaybackReady(trailer.gen);
}
function onTrailerEnded(e: Event): void {
  const el = e.currentTarget as HTMLVideoElement | null;
  if (!el || !trailer.open) return;
  restartTrailer(el);
}
function onTrailerError(e: Event): void {
  if (!trailer.open || trailer.loading || !isCurrentVideo(e)) return;
  if (Date.now() < muteVideoErrorUntil) return;
  // 已经有画面再抛 error 多为切源瞬间的伪错误 / 解码抖动，别切走
  if (videoHasPicture(trailerVideoEl.value)) { markPlaybackReady(trailer.gen); return; }
  clearTrailerGuard();
  markTrailerFail(trailer.currentUrl, '视频元素加载失败（连接被拒 / 超时 / 编码不支持）');
  void handlePlaybackFailure();
}
/** 「忘记此源」：清掉该番号的成功源记忆，下次重新查 */
async function forgetTrailerSource(): Promise<void> {
  const r = await runActionData(
    () => api.discovery.trailerSuccess({ vid: trailerVid(), forget: true }),
    { label: '清除成功源记忆', silent: true },
  );
  trailer.fromSuccess = false;
  trailer.memoryUrl = '';
  if (r) ElMessage.success('已清除该番号的成功源记忆');
  else ElMessage.warning('清除失败，请稍后重试');
}

async function copyUrl(url: string): Promise<void> {
  if (!url) return;
  if (!navigator.clipboard?.writeText) {
    ElMessage.warning('当前环境不支持剪贴板');
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    ElMessage.success('已复制源地址');
  } catch {
    ElMessage.warning('复制失败');
  }
}

/** 另存当前「已验证可播放」的原始地址；HLS 是播放列表，主进程会明确拒绝 */
async function downloadTrailer(): Promise<void> {
  const url = trailer.playableUrl || trailer.currentUrl;
  if (!url) return;
  const r = await runActionData(
    () => api.discovery.prepareTrailer({ vid: trailerVid(), url }),
    { label: '下载预告片' },
  );
  if (!r) return;
  if (r.ok && r.filePath) ElMessage.success(`已保存到 ${r.filePath}`);
  else ElMessage.warning(r.reason || '另存失败');
}

/** 资源链接下载：走同一条代理通道，文件名带番号前缀避免互相覆盖 */
function downloadName(l: VideoDetailLink): string {
  const vid = String(detail.value?.vid || props.item?.vid || 'misc')
    .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
  const name = String(l.title && l.title !== l.host ? l.title : 'file')
    .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 90);
  return `${vid}_${name}`;
}

async function downloadLink(l: VideoDetailLink): Promise<void> {
  if (l.kind === 'magnet') return;
  dlMap.value = { ...dlMap.value, [l.url]: true };
  try {
    const savePath = await runActionData<string>(
      () => api.download.file({
        url: l.url,
        name: downloadName(l),
        vid: detail.value?.vid || props.item?.vid,
        subDir: 'resources',
        timeout: 120,
      }),
      { label: '下载' },
    );
    if (savePath) ElMessage.success(`已保存到 ${savePath}`);
  } finally {
    dlMap.value = { ...dlMap.value, [l.url]: false };
  }
}

function resetTrailer(): void {
  clearTrailerGuard();
  destroyHls();
  muteVideoErrorUntil = Date.now() + 800;
  try { trailerVideoEl.value?.pause(); } catch { /* ignore */ }
  trailerGen++;
  fallbackInFlight = false;
  guardExtensions = 0;
  successReported = false;
  Object.assign(trailer, initialTrailer());
}

/* ---------- 意向收藏 ----------
   详情属于「应用内查看」入口，片子未必在本地库里。收藏把当时能拿到的信息
   整份存快照（番号/封面/评分/…），清单页离线也能看到收藏的是什么。 */
const wished = ref(false);
const wishPending = ref(false);

function wishPayload(): WishInput {
  const d = detail.value;
  const it = props.item;
  return {
    videoId: d?.videoId || it?.videoId || '',
    vid: d?.vid || it?.vid || '',
    title: d?.title || it?.title || '',
    coverUrl: d?.coverUrl || it?.coverUrl || '',
    coverFallbackUrl: d?.coverFallbackUrl || it?.coverFallbackUrl || '',
    sourceUrl: d?.sourceUrl || it?.detailUrl || '',
    releaseDate: d?.releaseDate || '',
    duration: Number(d?.duration) || 0,
    rating: Number(d?.rating) || 0,
    director: d?.director || '',
    maker: d?.maker || '',
    label: d?.label || '',
    genres: Array.isArray(d?.genres) ? [...d.genres] : [],
    cast: (d?.cast || []).map(c => c?.name).filter(Boolean) as string[],
  };
}

async function refreshWishState(): Promise<void> {
  const p = wishPayload();
  if (!p.videoId && !p.vid) { wished.value = false; return; }
  const r = await runActionData(() => api.discovery.wishlistHas(p), { silent: true });
  wished.value = !!r?.has;
}

async function onToggleWish(): Promise<void> {
  const p = wishPayload();
  if (!p.videoId && !p.vid) {
    ElMessage.warning('这部片子没有番号/影片 ID，无法加入收藏');
    return;
  }
  wishPending.value = true;
  try {
    if (wished.value) {
      const r = await runActionData(() => api.discovery.wishlistRemove(p), { label: '取消收藏' });
      if (r?.removed) {
        wished.value = false;
        ElMessage.success('已从意向收藏移除');
        emit('wishChanged');
      }
    } else {
      const r = await runActionData(() => api.discovery.wishlistAdd(p), { label: '加入意向收藏' });
      if (r) {
        wished.value = true;
        ElMessage.success(r.added ? '已加入意向收藏，可在「发现 → 意向收藏」查看' : '已在意向收藏中（已刷新信息）');
        emit('wishChanged');
      }
    }
  } finally {
    wishPending.value = false;
  }
}

watch(() => payload.value?.detail, () => { void refreshWishState(); });

function onSearchVid(): void {
  const vid = detail.value?.vid || props.item?.vid;
  if (!vid) return;
  emit('searchVid', vid);
  close();
}

/* ---------- 评论展开 ---------- */
const shownComments = computed(() => {
  const list = detail.value?.comments || [];
  return showAll.value ? list : list.slice(0, 5);
});

/* ---------- 加载 ---------- */
async function load(force = false): Promise<void> {
  const it = props.item;
  if (!it) return;
  if (!hasApi || !api?.discovery?.videoDetail) {
    errorText.value = '当前环境不支持在线详情（缺少 discovery IPC）';
    return;
  }
  // 同一部片正在加载 → 忽略重复触发（watch(visible) + watch(item) 同 tick 双发）。
  // force=true（刷新按钮）绕过去重；换片时 key 不同自然放行。
  const key = `${it.videoId || ''}|${it.detailUrl || ''}|${it.vid || ''}`;
  if (!force && inflightKey === key) return;
  inflightKey = key;
  loading.value = true;
  errorText.value = '';
  if (!payload.value) payload.value = null; // 仅首次无数据时清空；强制刷新时保留旧内容避免闪烁（DISC-2）
  try {
    const r = await api.discovery.videoDetail({
      videoId: it.videoId || '',
      url: it.detailUrl || '',
      force,
      // 列表页已知字段种子：JavDB 详情解析缺字段时兜底补齐 vid/title/cover
      seed: { vid: it.vid, title: it.title, cover: it.coverUrl },
    });
    if (r?.ok && r.data) {
      payload.value = r.data;
      activeDetailKey.value = key; // 完整详情到手，从种子切换到真数据
      // 图片降级记录由 watch(() => payload.value?.detail) 统一清，不用在这里逐个 reset
      showAll.value = false;
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      }
    } else {
      errorText.value = r?.error || '获取详情失败';
    }
  } catch (e: any) {
    errorText.value = e?.message || String(e);
  } finally {
    loading.value = false;
    inflightKey = '';
  }
}

function close(): void {
  lb.open = false;
  emit('close');
}

/* ---------- 键盘：Esc 关闭；大图打开时 ←/→ 翻页 ---------- */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (trailer.open) { resetTrailer(); return; }
    if (lb.open) { lb.open = false; return; }
    close();
    return;
  }
  if (!lb.open) return;
  if (e.key === 'ArrowLeft') { stepLightbox(-1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { stepLightbox(1); e.preventDefault(); }
}

watch(() => props.visible, v => {
  if (v) {
    window.addEventListener('keydown', onKey);
    void load(false);
  } else {
    window.removeEventListener('keydown', onKey);
    lb.open = false;
    resetTrailer();
    // 面板关了，还在排队的图没必要继续下载（用户在看别的）
    cancelPreload();
    wished.value = false;
  }
});

// 面板开着时换片（榜单里点另一张卡）→ 重新加载
watch(() => props.item?.videoId || props.item?.vid, () => {
  if (props.visible) void load(false);
});

/* ---------- 探测进度事件：组件挂载即订阅，随组件销毁注销 ---------- */
onMounted(() => {
  if (hasApi && api?.discovery?.onStreamingProgress) {
    unsubStreamingProgress = api.discovery.onStreamingProgress(onStreamingProgress);
  }
  if (hasApi && api?.discovery?.onMagnetProgress) {
    unsubMagnetProgress = api.discovery.onMagnetProgress(onMagnetProgress);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  cancelPreload();
  clearTrailerGuard();
  destroyHls();
  if (unsubStreamingProgress) { unsubStreamingProgress(); unsubStreamingProgress = null; }
  if (unsubMagnetProgress) { unsubMagnetProgress(); unsubMagnetProgress = null; }
});

defineExpose({ load });
</script>

<style scoped>
/* ===== 浮层骨架 ===== */
.vd-root {
  position: fixed;
  /* 关键：无边框窗的自定义标题栏 z-index=3000，浮层必须从标题栏下方开始，
     否则头部右侧的「刷新 / 浏览器打开 / 关闭」会被标题栏压住 —— 看得见却点不到。 */
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  /* 必须高于演员作品面板（2200）：详情也会从作品面板里打开，
     层级低了会被父面板整块盖住 —— 看得见却点不到。 */
  z-index: 2400;
  display: flex;
  justify-content: flex-end;
}
.vd-mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, .45);
}
html:not(.dark) .vd-mask {
  background: rgba(20, 24, 31, .32);
  backdrop-filter: blur(2px);
}

.vd-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(920px, 94vw);
  height: 100%;
  background: var(--window-bg);
  color: var(--window-fg);
  border-left: 1px solid var(--divider-color);
  box-shadow: var(--elev-3);
  /* 容器查询：真实可用宽由面板自身决定，断点必须查容器而不是视口 */
  container: vd / inline-size;
}

/* 进出场：遮罩淡入 + 面板右侧滑入 */
.vd-enter-active, .vd-leave-active {
  transition: opacity var(--dur-base) var(--ease-standard);
}
.vd-enter-active .vd-panel, .vd-leave-active .vd-panel {
  transition: transform var(--dur-slow) var(--ease-decelerate);
}
.vd-enter-from, .vd-leave-to { opacity: 0; }
.vd-enter-from .vd-panel, .vd-leave-to .vd-panel { transform: translateX(28px); }

/* ===== 头部 ===== */
.vd-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--sp-4);
  border-bottom: 1px solid var(--divider-color);
  background: linear-gradient(180deg, var(--toolbar-bg), transparent);
}
.head-main { flex: 1; min-width: 0; }
.head-line {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.vd-vid {
  font-size: var(--fs-xl);
  font-weight: var(--fw-bold);
  letter-spacing: var(--ls-snug);
  color: var(--el-color-primary);
}
.vd-title {
  margin: 4px 0 0;
  font-size: var(--fs-base);
  font-weight: var(--fw-regular);
  line-height: var(--lh-snug);
  color: var(--window-sub-fg);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.head-ops {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-shrink: 0;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--window-muted-fg);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-standard);
}
.icon-btn:hover {
  color: var(--window-fg);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.icon-btn:hover .el-icon { transform: rotate(90deg); }
.icon-btn .el-icon { transition: transform var(--dur-base) var(--ease-spring); }

/* ===== 主体 ===== */
.vd-body {
  flex: 1 1 auto;
  min-height: 0;
}
.vd-body :deep(.el-scrollbar__wrap) { padding: var(--sp-4) var(--sp-4) var(--sp-6); }

/* 错误块 / 提示条：统一走 design-system 的 .ds-error / .ds-note，这里只补间距 */
.vd-body :deep(.ds-note) { margin-bottom: var(--sp-3); }

/* ===== 概览：横向电影感主视觉 =====
   层次（isolation 隔离，避免 backdrop 影响外部）：
     .hero-bg    封面放大模糊铺满 → 把剩下的横向空间变成「有内容的背景」
     .hero-scrim 斜向渐变遮罩 → 保证前景文字对比度，亮暗主题自动适配
     .hero-inner 海报（自然比例）+ 信息区 */
.vd-hero {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
  background: var(--card-bg);
  isolation: isolate;
}
.hero-bg {
  position: absolute;
  inset: -32%;
  background-position: center;
  background-size: cover;
  background-repeat: no-repeat;
  filter: blur(46px) saturate(1.3);
  transform: scale(1.04);
  opacity: .5;
  z-index: 0;
}
html:not(.dark) .hero-bg { opacity: .3; }
/* 斜向遮罩：左侧（海报+文字区）压得更实，右侧保留一点画面 */
.hero-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: linear-gradient(
    102deg,
    color-mix(in srgb, var(--window-bg) 94%, transparent) 0%,
    color-mix(in srgb, var(--window-bg) 82%, transparent) 34%,
    color-mix(in srgb, var(--window-bg) 52%, transparent) 72%,
    color-mix(in srgb, var(--window-bg) 34%, transparent) 100%);
}
.hero-inner {
  position: relative;
  z-index: 2;
  display: flex;
  /* display: grid;
  grid-template-columns: clamp(160px, 23%, 216px) minmax(0, 1fr); */
  gap: var(--sp-5);
  padding: var(--sp-4);
  align-items: start;
  min-height: 236px;
}

.cover-box {
  position: relative;
  width: 100%;
  margin: 0;
  border-radius: var(--r-md);
  overflow: hidden;
  /* 不锁比例：横版/竖版封面都按自身比例显示，不再压出灰边 */
  display: flex;
  align-items: flex-start;
  justify-content: center;
  box-shadow: 0 14px 34px rgba(0, 0, 0, .38);
  background: color-mix(in srgb, var(--window-fg) 8%, var(--card-bg));
}
.cover-box img {
  width: 100%;
  height: auto;
  display: block;
}
.cover-box.clickable { cursor: zoom-in; }
.cover-box img { transition: transform var(--dur-slow) var(--ease-smooth); }
.cover-box.clickable:hover img { transform: scale(1.03); }
/* 没封面时给占位一个竖版比例，避免信息块挤成一条 */
.vd-hero.no-cover .cover-box { aspect-ratio: 147 / 200; align-items: center; }
.cover-zoom {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-full);
  background: rgba(0, 0, 0, .45);
  color: #fff;
  opacity: 0;
  transition: opacity var(--dur-fast) var(--ease-standard);
}
.cover-box.clickable:hover .cover-zoom { opacity: 1; }
.cover-fallback {
  font-size: var(--fs-base);
  color: var(--window-muted-fg);
  padding: 0 var(--sp-2);
  text-align: center;
  word-break: break-all;
}

/* 右侧信息区：评分条 → 信息网格 → 数据轨，纵向三段填满，不留大片空白 */
.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  /* min-width: 0; */
}
.score-line {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}
.score-num {
  font-size: 40px;
  line-height: 1;
  font-weight: var(--fw-bold);
  letter-spacing: -0.02em;
  color: var(--fg-warning);
}
.score-side {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.score-k {
  flex-shrink: 0;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}
.score-bar {
  flex: 1 1 auto;
  height: 6px;
  border-radius: var(--r-full);
  overflow: hidden;
  background: color-mix(in srgb, var(--window-fg) 10%, transparent);
}
.score-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--el-color-warning), var(--el-color-warning-light-3));
  transition: width var(--dur-slow) var(--ease-decelerate);
}
.score-sub {
  flex-shrink: 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

.stat-rail {
  display: flex;
  /* gap: var(--sp-2); */
  /* flex-wrap: wrap; */
}
.stat {
  flex: 1 1 92px;
  min-width: 87px;
  text-align: center;
  margin-right: 8px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: var(--sp-2);
  border-radius: var(--r-md);
  border: 1px solid var(--divider-color);
  background: color-mix(in srgb, var(--window-bg) 34%, transparent);
}
.stat b {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--window-fg);
}
.stat span {
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));
  gap: var(--sp-2) var(--sp-4);
  align-content: start;
}
.meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding-bottom: var(--sp-2);
  border-bottom: 1px dashed var(--divider-color);
}
.meta-item .k {
  font-size: var(--fs-sm);
  color: var(--window-muted-fg);
}
.meta-item .v {
  min-width: 0;
  font-size: var(--fs-md);
  color: var(--window-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-item .v.score {
  color: var(--fg-warning);
  font-weight: var(--fw-semibold);
}

/* 分区 */
.vd-sec { margin-top: var(--sp-5); }
.xsite-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.xsite-mode { margin-left: 4px; font-size: 10px; opacity: .6; }
/* 在线预览：按钮挂在预览图区标题行右侧；结果图块带来源角标 */
.online-preview-btn { margin-left: auto; }
.online-preview-tile { position: relative; }
.online-preview-badge {
  position: absolute; left: var(--sp-1); bottom: var(--sp-1);
  padding: 0 var(--sp-2); border-radius: var(--r-full);
  font-size: var(--fs-2xs); line-height: 18px;
  color: #fff;
  background: color-mix(in srgb, var(--el-color-success) 78%, transparent);
}
.sec-title {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 0 var(--sp-3);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  letter-spacing: var(--ls-snug);
  color: var(--window-muted-fg);
}
/* 微型标签 + 渐隐细线：窄面板里比 el-divider 的贯通灰线更安静 */
.sec-title::after {
  content: '';
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}
.sec-count {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
}
/* 预加载进度：一眼区分「正在拉图」和「图全部就位」 */
.sec-load {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.sec-hint {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

/* 分区头：标题（带渐隐细线）与右侧操作（排序/设置）同一行 */
.sec-head {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin: 0 0 var(--sp-3);
}
.sec-head .sec-title { flex: 1; margin: 0; }
.sec-head-ops { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
.mag-sort { width: 92px; }
.mag-sort :deep(.el-select__wrapper) { min-height: 26px; }

/* ===== T2 在线片源：分组卡片 =====
   这些类此前一个样式都没定义，<a> 默认 inline 全挤在同一行，根本分不清。
   现在按「有资源 / 无资源」分组，每站一张独立卡片。 */
/* 手动触发探测前的引导区：说明「为什么不再自动跑」并给出显式入口 */
.ss-manual {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--sp-2);
  padding: var(--sp-3);
  border: 1px solid var(--el-border-color-lighter, rgba(128, 128, 128, .24));
  border-radius: var(--r-sm);
}
.ss-manual .sec-hint { margin: 0; }
.ss-groups { display: flex; flex-direction: column; gap: var(--sp-4); }
.ss-group-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin: 0 0 var(--sp-2);
  padding: 0;
  border: none;
  background: transparent;
  font-size: var(--fs-xs);
  font-weight: var(--fw-medium);
  font-family: inherit;
  color: var(--window-muted-fg);
  text-align: left;
  cursor: default;
  width: fit-content;
}
/* 可折叠组头：整行可点 + 箭头指示展开方向 */
.ss-group.is-collapsible > .ss-group-head {
  cursor: pointer;
  width: 100%;
  padding: 2px 0;
  border-radius: var(--r-sm);
  transition: color var(--dur-fast) var(--ease-standard);
}
.ss-group.is-collapsible > .ss-group-head:hover { color: var(--window-fg); }
.ss-caret {
  margin-left: auto;
  font-size: 12px;
  transition: transform var(--dur-fast) var(--ease-standard);
}
.ss-caret.on { transform: rotate(90deg); }
/* 单站重探按钮：卡片右上角小刷新，点击只重探该站 */
.ss-card-ops { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.ss-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--card-bg);
  color: var(--window-muted-fg);
  cursor: pointer;
  padding: 0;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.ss-retry:hover {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
}
.ss-retry :deep(.el-icon) { animation: none; }
.ss-probing .ss-retry :deep(.el-icon) { animation: ss-spin 1s linear infinite; }

/* 探测过程：站点卡片逐个点亮（排队灰 → 探测中蓝闪 → 终态绿/灰/红），完成后收拢 */
.ss-probing-panel .ss-dot.is-probing { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.ss-probe-card { cursor: default; }
.ss-probe-card.is-queued { opacity: .45; }
.ss-probe-card.is-probing {
  border-left-color: var(--el-color-primary);
  animation: ss-pulse 1.4s ease-in-out infinite;
}
.ss-probe-card.is-ok { border-left-color: var(--el-color-success); }
.ss-probe-card.is-ok .ss-state { color: var(--fg-success); }
.ss-probe-card.is-miss { opacity: .7; }
.ss-probe-card.is-error, .ss-probe-card.is-skipped { border-left-color: var(--el-color-danger); opacity: .6; }
.ss-probe-card.is-error .ss-state, .ss-probe-card.is-skipped .ss-state { color: var(--el-color-danger); }
.ss-probe-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: 0 0 auto;
  background: var(--divider-color);
}
.ss-probe-card.is-probing .ss-probe-dot { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.ss-probe-card.is-ok .ss-probe-dot { background: var(--el-color-success); }
.ss-probe-card.is-error .ss-probe-dot, .ss-probe-card.is-skipped .ss-probe-dot { background: var(--el-color-danger); }
.ss-probe-card.is-miss .ss-probe-dot { background: var(--window-muted-fg); }
@keyframes ss-pulse {
  0%, 100% { background: var(--card-bg); }
  50% { background: color-mix(in srgb, var(--el-color-primary) 8%, var(--card-bg)); }
}
@keyframes ss-blink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
.spin { animation: ss-spin 1s linear infinite; }
@keyframes ss-spin { to { transform: rotate(360deg); } }
.ss-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.ss-dot.is-found { background: var(--el-color-success); }
.ss-dot.is-miss { background: var(--window-muted-fg); opacity: .55; }
.ss-dot.is-failed { background: var(--el-color-danger); opacity: .8; }
.ss-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: var(--sp-2);
}
.ss-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px var(--sp-3);
  border: 1px solid var(--divider-color);
  border-left: 3px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--sidebar-hover-bg);
  color: var(--window-fg);
  text-decoration: none;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring),
              opacity var(--dur-fast) var(--ease-standard);
}
.ss-card.is-found { border-left-color: var(--el-color-success); }
.ss-card.is-miss { opacity: .68; }
.ss-card.is-failed { opacity: .55; border-left-color: var(--el-color-danger); }
.ss-card:hover {
  opacity: 1;
  border-color: var(--el-color-primary);
  transform: translateY(-2px);
}
.ss-card-top { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); min-width: 0; }
.ss-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
}
.ss-card-link { flex: 0 0 auto; font-size: 13px; color: var(--fg-success); }
.ss-card-foot { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ss-state {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}
.ss-card.is-found .ss-state { color: var(--fg-success); }
.ss-tag {
  flex: 0 0 auto;
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 14%, transparent);
}
/* 设置 popover：开关与站点勾选也补上布局，否则同样挤成一行 */
.ss-set { display: flex; flex-direction: column; gap: var(--sp-2); }
/* 快捷项单行横排：三个设置挤一行，不再各占一大行 */
.ss-set-quick {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px var(--sp-3);
}
.ss-q-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--window-fg);
  cursor: pointer;
  white-space: nowrap;
}
.ss-set-title { font-size: var(--fs-xs); font-weight: var(--fw-medium); color: var(--window-muted-fg); }
.ss-set-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 var(--sp-2);
  max-height: 220px;
  overflow-y: auto;
}
.ss-set-list :deep(.el-checkbox) { margin-right: 0; height: 24px; }
.ss-set-list :deep(.el-checkbox__label) {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 4px;
}
/* 站点信誉统计：成功/失败/超时三段计数，帮助用户决定要禁用哪个死站 */
.ss-site-name { font-size: var(--fs-sm); }
.ss-site-stat { margin-left: auto; padding-left: 8px; font-size: var(--fs-2xs); color: var(--window-muted-fg); white-space: nowrap; }
.ss-set-title { display: inline-flex; align-items: center; gap: 8px; }
.ss-set-count { font-weight: var(--fw-semibold); color: var(--el-color-primary); }
.ss-set-batch { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; }
.ss-batch-btn {
  padding: 1px 8px;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  background: var(--card-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-2xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard), border-color var(--dur-fast) var(--ease-standard);
}
.ss-batch-btn:hover { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
.ss-set-note {
  margin: 4px 0 0;
  font-size: var(--fs-xs);
  line-height: 1.5;
  color: var(--window-muted-fg);
}
/* 探测中的按钮：icon 旋转提示进行中；不用 el-button loading（会禁用点击，
   探测 10-20s 期间「重新探测」点了没反应） */
.ss-probing :deep(.el-icon) { animation: ss-spin 1s linear infinite; }
@keyframes ss-spin { to { transform: rotate(360deg); } }

/* 在线片源偏好筛选：chips 与磁力标签同一视觉语言 */
.ss-prefs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 2px 0 var(--sp-3);
}
.ss-pref-note { font-size: var(--fs-xs); color: var(--window-muted-fg); }

/* 磁力：标签筛选 chips（ss-chip 复用同一套规则） */
.mag-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: var(--sp-3); }
.mag-tag-chip, .ss-chip {
  padding: 2px 10px;
  border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: var(--card-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.mag-tag-chip:hover, .ss-chip:hover { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
.mag-tag-chip.on, .ss-chip.on {
  color: #fff;
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

/* 磁力行：在原有 link-row 基础上补标签与体积 */
.mag-row { flex-wrap: wrap; }
.mag-size { color: var(--window-sub-fg); }
/* 磁力聚合搜索：引擎状态 chips + 来源徽标 */
/* 引擎 tab：可点击切换（全部/分源），复用探测卡片的状态色 */
.mg-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 10px;
  border-radius: var(--r-full);
  border: 1px solid var(--divider-color);
  background: var(--card-bg);
  color: var(--window-sub-fg);
  font-size: var(--fs-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.mg-tab:hover { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
.mg-tab.on { color: #fff; background: var(--el-color-primary); border-color: var(--el-color-primary); }
.mg-tab .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--divider-color); flex: 0 0 auto; }
.mg-tab.is-loading .dot { background: var(--el-color-primary); animation: ss-blink 0.9s ease-in-out infinite; }
.mg-tab.is-ok .dot { background: var(--el-color-success); }
.mg-tab.is-empty { opacity: .6; }
.mg-tab.is-error .dot { background: var(--el-color-danger); }
/* 本地数据标识：标题旁的小徽标（库内数据 + 最近搜索时间） */
.mg-local-chip {
  padding: 1px 8px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 12%, transparent);
  vertical-align: middle;
}
.mg-engines {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: var(--sp-3);
}
.mg-src-chip {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 16px;
  color: var(--window-muted-fg);
  background: color-mix(in srgb, var(--window-muted-fg) 12%, transparent);
}
.mg-src-chip.multi {
  color: #fff;
  background: var(--el-color-primary);
  font-weight: var(--fw-semibold);
}
.mg-more { margin-top: var(--sp-2); }
.mg-filter-row { display: flex; align-items: center; gap: var(--sp-2); margin-top: var(--sp-2); }
.mag-tags-inline { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.mag-tag {
  padding: 0 6px;
  border-radius: var(--r-sm);
  font-size: var(--fs-2xs);
  line-height: 16px;
  font-weight: var(--fw-semibold);
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 30%, transparent);
}

/* chips */
.chip-row, .cast-row { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
.chip {
  padding: 2px var(--sp-3);
  border-radius: var(--r-full);
  font-size: var(--fs-sm);
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
  border: 1px solid var(--divider-color);
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.chip:hover {
  color: var(--el-color-primary);
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}

/* 演员卡片：外层是 div[role=button]（内部要放「屏蔽」按钮，不能嵌套 button），
   字体/颜色/对齐显式继承，保证和 .chip 排在一起高度一致。 */
.cast-item {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: 3px var(--sp-2) 3px 3px;
  border-radius: var(--r-full);
  background: var(--card-bg);
  border: 1px solid var(--divider-color);
  max-width: 240px;
  font: inherit;
  color: inherit;
  text-align: left;
  transition: border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
/* 「可点」要给明确反馈：只有本地有档案的演员点了才有去处 */
.cast-item.clickable { cursor: pointer; }
.cast-item.clickable:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.cast-item:not(.clickable) { cursor: help; }
.cast-item:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
.avatar {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: var(--r-full);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  display: flex;
  align-items: center;
  justify-content: center;
}
.avatar img { width: 100%; height: 100%; object-fit: cover; }
.avatar-ph { font-size: var(--fs-xs); color: var(--window-muted-fg); }
.cast-name { font-size: var(--fs-sm); color: var(--window-fg); }
/* 三态标记：语义色当文字用（项目约定 --fg-* 才是文字变量） */
.cast-flag {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 14px;
  white-space: nowrap;
}
.cast-flag.is-owned {
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 14%, transparent);
}
.cast-flag.is-image {
  color: var(--fg-info);
  background: color-mix(in srgb, var(--el-color-info) 14%, transparent);
}
.cast-flag.is-none {
  color: var(--window-muted-fg);
  background: var(--sidebar-hover-bg);
}
/* 演员「屏蔽」按钮：低调的次级操作，激活（已屏蔽）转红 */
.cast-block-btn {
  flex-shrink: 0;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--el-color-danger) 40%, transparent);
  border-radius: var(--r-full);
  background: transparent;
  color: var(--el-color-danger);
  font-size: var(--fs-2xs);
  line-height: 15px;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
              color var(--dur-fast) var(--ease-standard);
}
.cast-block-btn:hover { background: color-mix(in srgb, var(--el-color-danger) 12%, transparent); }
.cast-block-btn.on {
  color: #fff;
  background: var(--el-color-danger);
  border-color: var(--el-color-danger);
}

/* 预览图 */
.thumb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
  gap: var(--sp-2);
}
.thumb-tile {
  position: relative;
  padding: 0;
  border: 1px solid var(--divider-color);
  border-radius: var(--r-sm);
  overflow: hidden;
  background: var(--sidebar-hover-bg);
  aspect-ratio: 4 / 3;
  cursor: zoom-in;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.thumb-tile:hover {
  transform: translateY(-2px);
  border-color: var(--el-color-primary);
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.thumb-tile.broken { cursor: default; }
.thumb-tile.broken:hover { transform: none; border-color: var(--divider-color); }
/* 首格预告片：封面作底 + 暗化遮罩 + 播放图标（参考 other-func.js 的 trailer-tile） */
.thumb-tile.trailer-tile {
  cursor: pointer;
  border-color: color-mix(in srgb, var(--el-color-primary) 55%, var(--divider-color));
}
.trailer-tile-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  filter: saturate(.8) brightness(.55);
  transition: filter var(--dur-fast) var(--ease-standard);
}
.trailer-tile-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: #fff;
  text-shadow: 0 1px 4px rgba(0, 0, 0, .75);
}
.trailer-tile-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding-left: 2px;
  border: 1px solid rgba(255, 255, 255, .8);
  border-radius: 50%;
  background: rgba(0, 0, 0, .42);
  font-size: 16px;
}
.trailer-tile-text { font-size: var(--fs-xs); font-weight: var(--fw-bold); }
.thumb-tile.trailer-tile:hover .trailer-tile-bg { filter: saturate(1) brightness(.72); }
.tile-ph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: var(--fs-xs);
  color: var(--window-muted-fg);
}

/* 链接 */
.link-group { margin-bottom: var(--sp-3); }
.group-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
}
.group-tag {
  padding: 1px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  border: 1px solid transparent;
}
.group-tag.t-download {
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-success) 34%, transparent);
}
.group-tag.t-preview {
  color: var(--fg-info);
  background: color-mix(in srgb, var(--el-color-info) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-info) 34%, transparent);
}
.group-tag.t-magnet {
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-warning) 34%, transparent);
}
.group-count { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

.link-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-2) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-md);
  background: var(--card-bg);
  margin-bottom: var(--sp-2);
  transition: border-color var(--dur-fast) var(--ease-standard),
              background var(--dur-fast) var(--ease-standard);
}
.link-row:hover {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 7%, transparent);
}
.link-main { flex: 1; min-width: 0; }
.link-title {
  font-size: var(--fs-base);
  color: var(--window-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.link-sub {
  margin-top: 2px;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.link-sub .host { color: var(--window-sub-fg); }
.link-ops { display: flex; gap: var(--sp-2); flex-shrink: 0; }

/* 评论 */
.cmt-list { display: flex; flex-direction: column; gap: var(--sp-2); }
.cmt {
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-md);
  border: 1px solid var(--divider-color);
  background: var(--card-bg);
}
.cmt-head {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}
.cmt-user { color: var(--window-sub-fg); font-weight: var(--fw-medium); }
.cmt-score {
  padding: 0 5px;
  border-radius: var(--r-full);
  line-height: 14px;
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 16%, transparent);
}
.cmt-date { margin-left: auto; }
.cmt-text {
  margin: 4px 0 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-normal);
  color: var(--window-fg);
  white-space: pre-wrap;
  word-break: break-word;
}
/* 评论里的链接：必须一眼看出是链接，且可点 */
.cmt-link {
  color: var(--el-color-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard);
}
.cmt-link:hover { color: var(--el-color-primary-light-3); }
.more-btn {
  margin-top: var(--sp-2);
  padding: var(--sp-1) var(--sp-3);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-full);
  background: transparent;
  color: var(--window-sub-fg);
  font-size: var(--fs-xs);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-standard),
              border-color var(--dur-fast) var(--ease-standard);
}
.more-btn:hover {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

.vd-foot {
  margin: var(--sp-5) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  text-align: right;
}

/* 骨架屏：与真实概览同构，避免加载完成时布局跳一下 */
.sk-hero {
  display: grid;
  grid-template-columns: clamp(160px, 23%, 216px) minmax(0, 1fr);
  gap: var(--sp-5);
  padding: var(--sp-4);
  border: 1px solid var(--divider-color);
  border-radius: var(--r-lg);
}
.sk-cover { width: 100%; aspect-ratio: 16 / 10; border-radius: var(--r-md); }
.sk-lines { display: flex; flex-direction: column; gap: var(--sp-3); padding-top: var(--sp-2); }
.sk-line { height: 14px; border-radius: var(--r-sm); }

/* ===== 预览图大图 =====
   同样要避开标题栏；z-index 必须高于标题栏（3000），否则关闭按钮被压住点不到。 */
.lb-root {
  position: fixed;
  top: var(--titlebar-height, 30px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 3400;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  padding: var(--sp-4);
  background: rgba(0, 0, 0, .92);
}
/* 【必须 flex: 1 1 0】舞台高度不能被图片内容带着走 —— 见下方 .lb-img 的说明 */
.lb-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  width: 100%;
  min-height: 0;
  flex: 1 1 0;
}
.lb-frame {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
/* 【关键】绝对定位铺满 + contain。
   以前是「裸 img，只给 max-width/max-height」：
     · 竖屏图固有高度很大，会把 flex 容器的 hypothetical size 撑起来，
       反挤下面的胶片条 → 胶片条被压矮 → 溢出 → 冒出竖向滚动条；
     · 横屏切竖屏时舞台高度随之变化，主图与胶片条一起跳一下。
   现在主图框永远等于舞台剩余空间，图片只在框内缩放，比例怎么变都不影响外框。 */
.lb-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: var(--r-sm);
}
.lb-broken {
  /* 加载失败时沿用同一个框：不会在竖/横之间换来换去导致布局抖 */
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  color: #c9ced6;
  font-size: var(--fs-sm);
}
.lb-broken .el-icon { font-size: 28px; opacity: .8; }
.lb-broken p { margin: 0; }

/* 左右翻页：独立大热区，不再和「点空白关闭」抢手势 */
.lb-nav {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 72px;
  border: none;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .12);
  color: #fff;
  font-size: 20px;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
.lb-nav:hover:not(:disabled) {
  background: rgba(255, 255, 255, .26);
  transform: scale(1.04);
}
.lb-nav:disabled { opacity: .3; cursor: default; }

.lb-index {
  flex: 0 0 auto;
  padding: 2px 12px;
  border-radius: var(--r-full);
  font-size: var(--fs-base);
  color: #fff;
  background: rgba(255, 255, 255, .16);
}
.lb-label { flex: 0 0 auto; font-size: var(--fs-xs); color: rgba(255, 255, 255, .66); }

/* T1b 预告片内嵌播放：舞台铺满 + 遮罩互斥
   loading / error / status 全部绝对定位覆盖，任何时刻只显示一层，绝不叠加。 */
.trailer-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  flex: 1 1 0;
  min-height: 0;
}
/* 【关键】必须给 video 明确尺寸：HLS/MSE 在读到元数据前固有尺寸只有 300×150，
   旧版只写 max-width/max-height → 画面缩在舞台中间一小块。 */
.trailer-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
.tp-stage { display: block; height: auto; min-height: 0; background: #000; }
.tp-stage.is-error .trailer-video { visibility: hidden; }
.tp-stage.is-busy .trailer-video { opacity: .42; }
.tp-overlay {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  padding: var(--sp-4);
  background: rgba(5, 7, 12, .94);
  color: rgba(255, 255, 255, .84);
  font-size: var(--fs-sm);
  text-align: center;
}
.tp-loading .el-icon { font-size: 30px; }
.tp-loading small,
.trailer-fail-note { font-size: var(--fs-xs); opacity: .66; line-height: 1.6; }
/* 错误态：不透明底色 + 顶部对齐可滚动，视频被 is-error 隐藏 */
.tp-broken {
  justify-content: flex-start;
  overflow: auto;
  padding: clamp(18px, 4vh, 40px) var(--sp-4);
  background: #080b12;
}
.tp-broken > .el-icon { font-size: 30px; color: #fca5a5; }
.tp-broken-title { font-size: var(--fs-base); font-weight: var(--fw-bold); color: #fecaca; }
.tp-broken .trailer-fail-note { max-width: min(620px, 92%); }
.tp-broken .trailer-diag { max-width: min(720px, 94%); }
.tp-retry { margin-top: var(--sp-2); }
/* 加载状态条贴舞台底部，不挡播放器控件、不占舞台中间 */
.tp-status {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  padding: 10px 16px 14px;
  background: linear-gradient(to top, rgba(0, 0, 0, .88), rgba(0, 0, 0, 0));
  color: rgba(255, 255, 255, .82);
  font-size: var(--fs-xs);
  text-align: center;
  pointer-events: none;
}
/* ===== 预告片播放页（tp-*）：标题条 + 全尺寸舞台 + 紧凑信息区 ===== */
.tp-root { padding: var(--sp-3); background: rgba(0, 0, 0, .78); }
/* 【最小化态】浮层缩成右下角小条：只显示标题与恢复按钮，解析/播放后台继续 */
.tp-root.is-minimized {
  top: auto;
  left: auto;
  right: 16px;
  bottom: 16px;
  width: 320px;
  height: auto;
  padding: var(--sp-2) var(--sp-3);
  background: rgba(16, 24, 32, .92);
  justify-content: flex-start;
  cursor: pointer;
}
.tp-root.is-minimized .tp-shell { display: none; }
.tp-root.is-minimized .tp-mini-row {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  color: #fff;
  font-size: 13px;
}
.tp-root.is-minimized .tp-mini-row .el-icon { color: var(--el-color-primary); }
.tp-mini-btn {
  border: none;
  background: transparent;
  color: #fff;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 12px;
}
.tp-mini-btn:hover { background: rgba(255, 255, 255, .16); }
.tp-shell {
  container-type: inline-size;
  container-name: tp;
  display: flex;
  flex-direction: column;
  width: min(1240px, 95vw);
  height: 100%;
  min-height: 0;
  flex: 1 1 0;
  border: 1px solid rgba(255, 255, 255, .14);
  border-radius: 14px;
  background: linear-gradient(180deg, #0c111b 0%, #05070c 100%);
  box-shadow: 0 28px 80px rgba(0, 0, 0, .7);
  overflow: hidden;
}
.tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-3);
  flex: 0 0 auto;
  min-height: 48px;
  padding: 7px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, .09);
  background: rgba(255, 255, 255, .035);
}
.tp-head-main { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
.tp-title {
  flex: 0 0 auto;
  font-size: var(--fs-base);
  font-weight: var(--fw-bold);
  letter-spacing: .01em;
  color: rgba(255, 255, 255, .94);
}
.tp-source-chip, .tp-state, .tp-memory-chip {
  flex: 0 0 auto;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 3px 9px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  border: 1px solid rgba(255, 255, 255, .16);
  background: rgba(255, 255, 255, .1);
  color: rgba(255, 255, 255, .78);
}
.tp-memory-chip { color: #7dd3fc; border-color: rgba(125, 211, 252, .42); background: rgba(56, 189, 248, .14); }
.tp-state.is-ok { color: #86efac; border-color: rgba(134, 239, 172, .4); background: rgba(34, 197, 94, .14); }
.tp-state.is-error { color: #fca5a5; border-color: rgba(252, 165, 165, .4); background: rgba(239, 68, 68, .14); }
.tp-state.is-loading, .tp-state.is-trying { color: #fcd34d; border-color: rgba(252, 211, 77, .36); background: rgba(234, 179, 8, .12); }
.tp-head-ops { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.tp-shell .tp-head-ops .el-button { color: rgba(255, 255, 255, .8); }
.tp-close { position: static; color: rgba(255, 255, 255, .8); }
.tp-close:hover { color: #fff; }

.tp-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 0 0 auto;
  max-height: 32%;
  overflow: auto;
  padding: 10px 16px 12px;
  border-top: 1px solid rgba(255, 255, 255, .09);
  background: rgba(255, 255, 255, .035);
}
.tp-addr-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tp-addr-label {
  flex: 0 0 72px;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .5);
}
.tp-addr {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, .08);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .06);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .72);
}
.tp-addr.is-playable { color: #86efac; background: rgba(34, 197, 94, .1); border-color: rgba(34, 197, 94, .25); }
.tp-shell .tp-info .el-button { color: rgba(255, 255, 255, .68); }
/* 画质条：脚本 trailer-quality-select 的 Electron 版 */
.tp-quality-row { margin-top: 2px; }
.tp-quality-select { width: 110px; flex: 0 0 auto; }
.tp-hint {
  flex: 0 0 auto;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .45);
  white-space: nowrap;
}
.tp-sources-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
  width: 100%;
  padding: 6px 10px;
  border: 1px solid rgba(255, 255, 255, .1);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .045);
  color: rgba(255, 255, 255, .6);
  font-size: var(--fs-2xs);
  cursor: pointer;
}
.tp-sources-head:hover { color: rgba(255, 255, 255, .9); background: rgba(255, 255, 255, .09); }
.tp-sources {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 150px;
  overflow: auto;
}
.tp-source-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .04);
  cursor: pointer;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .72);
}
.tp-source-row:hover { background: rgba(255, 255, 255, .1); }
.tp-source-row.is-current { border-color: rgba(56, 189, 248, .5); }
.tp-source-row.is-ok { background: rgba(34, 197, 94, .12); }
.tp-source-row.is-fail { opacity: .55; }
.tp-idx { flex: 0 0 20px; text-align: center; opacity: .6; }
.tp-src-name {
  flex: 0 0 auto;
  max-width: 170px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--fw-bold);
}
.tp-src-label { flex: 0 0 auto; opacity: .6; }
.tp-src-type {
  flex: 0 0 auto;
  padding: 0 5px;
  border: 1px solid rgba(255, 255, 255, .18);
  border-radius: 3px;
  font-size: 10px;
  line-height: 16px;
  letter-spacing: .04em;
  opacity: .75;
}
.tp-src-type.is-hls {
  color: #7dd3fc;
  border-color: rgba(125, 211, 252, .4);
  background: rgba(56, 189, 248, .12);
}
.tp-src-url {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: .55;
}
.tp-src-state { flex: 0 0 auto; }
.tp-source-row.is-ok .tp-src-state { color: #86efac; }
.tp-source-row.is-fail .tp-src-state { color: #fca5a5; }
@container tp (max-width: 760px) {
  .tp-head { flex-wrap: wrap; gap: 2px; }
  .tp-source-chip, .tp-state, .tp-memory-chip { max-width: 150px; }
  .tp-hint, .tp-src-label, .tp-src-url { display: none; }
  .tp-src-name { max-width: none; flex: 1 1 auto; }
  .tp-addr-label { flex-basis: 64px; }
}
/* 错误态诊断：逐条列出尝试过的源与失败原因，便于定位网络/代理问题 */
.trailer-diag {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: min(680px, 90%);
  max-height: 108px;
  overflow: auto;
  margin-top: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, .06);
  text-align: left;
}
.trailer-diag-row {
  font-size: var(--fs-2xs);
  line-height: 1.5;
  color: rgba(255, 255, 255, .6);
  word-break: break-all;
}

/* 胶片条：直接跳页
   overflow-y 必须显式关掉：只写 overflow-x:auto 时另一个轴会算成 auto，
   一旦被主图区挤矮（见 .lb-img 的说明）就会在缩略图上冒出竖向滚动条。 */
.lb-strip {
  flex: 0 0 auto;
  display: flex;
  gap: 6px;
  max-width: 100%;
  padding: 6px;
  overflow-x: auto;
  overflow-y: hidden;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, .06);
  scrollbar-width: thin;
}
.strip-tile {
  flex-shrink: 0;
  width: 52px;
  height: 40px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  overflow: hidden;
  background: rgba(255, 255, 255, .08);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-standard),
              transform var(--dur-fast) var(--ease-spring);
}
/* 铺满父框的图片：下沉到 .ds-img-cover（design-system.css） */
.strip-tile:hover { transform: translateY(-2px); }
.strip-tile.on { border-color: var(--el-color-primary); }
.strip-ph {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  font-size: var(--fs-2xs);
  color: rgba(255, 255, 255, .6);
}

.lb-close {
  position: absolute;
  top: var(--sp-3);
  right: var(--sp-4);
  color: #fff;
}
.lb-close:hover { color: #fff; }
.lb-enter-active, .lb-leave-active { transition: opacity var(--dur-base) var(--ease-standard); }
.lb-enter-from, .lb-leave-to { opacity: 0; }

/* ===== 响应式（容器查询：阈值按面板实际宽度定） ===== */
@container vd (max-width: 820px) {
  .score-num { font-size: 34px; }
  .meta-grid { grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); }
}
@container vd (max-width: 700px) {
  .hero-inner { grid-template-columns: clamp(132px, 26%, 180px) minmax(0, 1fr); gap: var(--sp-4); }
  .sk-hero { grid-template-columns: clamp(132px, 26%, 180px) minmax(0, 1fr); gap: var(--sp-4); }
  .hero-bg { filter: blur(34px); }
}
@container vd (max-width: 560px) {
  /* 窄面板：改成纵向堆叠，海报居中，信息铺满整宽 */
  .hero-inner, .sk-hero { grid-template-columns: minmax(0, 1fr); }
  .cover-box { max-width: 220px; margin: 0 auto; }
  .hero-scrim {
    background: linear-gradient(
      180deg,
      color-mix(in srgb, var(--window-bg) 92%, transparent) 0%,
      color-mix(in srgb, var(--window-bg) 74%, transparent) 100%);
  }
  .head-ops :deep(.el-button span) { display: none; }
  .link-row { flex-wrap: wrap; }
  .link-ops { width: 100%; }
}
</style>
