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
              <el-tag v-if="disliked" size="small" type="danger" effect="dark">不感兴趣</el-tag>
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
              <el-button
                size="small"
                :type="disliked ? 'danger' : 'default'"
                :icon="CircleClose"
                :loading="dislikePending"
                :title="disliked ? '撤销不感兴趣标记' : '标记不感兴趣（各在线列表会显示标签）'"
                @click="onToggleDislike">
                {{ disliked ? '已标记' : '不感兴趣' }}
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
                   （站点横版封面居多，强拉 147/200 会压出大片灰边）；评分以封面左下
                   徽章 + 信息网格行呈现，数据轨填满横向空间，避免「左边很高、右边很空」。 -->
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
                    <!-- 评分徽章：压在封面左下（站内原始 0~10 分值直接展示） -->
                    <span v-if="detail.rating" class="score-badge ds-num">{{ detail.rating.toFixed(2) }}</span>
                    <span v-if="coverSrc" class="cover-zoom" title="点击看大图">
                      <el-icon><ZoomIn /></el-icon>
                    </span>
                  </figure>

                  <div class="hero-info">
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
                      <div class="meta-item">
                        <span class="k">使用者评价</span>
                        <span class="v ds-num score">{{ detail.rating ? detail.rating.toFixed(2) : '—' }}</span>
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
              <section v-if="detail.thumbs.length || detail?.vid || item?.vid" class="vd-sec">
                <h4 class="sec-title">
                  预览图
                  <span class="sec-count ds-num">{{ detail.thumbs.length + (detail?.vid || item?.vid ? 1 : 0) + (previewSrc ? 1 : 0) }}</span>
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
                    v-if="detail?.vid || item?.vid"
                    type="button"
                    class="thumb-tile trailer-tile"
                    title="播放预告片（独立窗口，自动切换可用源）"
                    @click="openTrailerWindow()">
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
                      :src="thumbImgs.srcOf(i)"
                      :alt="`预览图 ${i + 1}`"
                      loading="lazy"
                      referrerpolicy="no-referrer"
                      @error="onThumbError(i)" />
                    <span v-else class="tile-ph ds-num">{{ i + 1 }}</span>
                  </button>
                </div>
              </section>

              <!-- 在线片源探测岛（F6-3 迁出）：取数在 use-streaming-probe，模板/私有样式在子组件 -->
              <StreamingSourceSection
                :vid="detail?.vid || item?.vid || ''"
                :detail-vid="detail?.vid || ''"
                :data-id="detail?.dataId"
                :payload-detail="payload?.detail ?? null"
                @close="onStreamingSectionClose" />
              <!-- 磁力聚合搜索岛（F6-2 迁出）：取数在 use-magnet-aggregate，模板/私有样式在子组件 -->
              <MagnetAggregateSection
                :vid="detail?.vid || item?.vid || ''"
                :detail-vid="detail?.vid || ''"
                :payload-detail="payload?.detail ?? null" />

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
                        :loading="dlLoading(l.url)"
                        @click="downloadLink(l)">{{ dlButtonText(l.url) }}</el-button>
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
                  :src="stripImgs.srcOf(i)"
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

        <!-- 预告片播放器浮层岛（F6-4 迁出）：逻辑在 use-trailer-player，模板/私有样式在子组件 -->
        <TrailerPlayerOverlay ref="trailerRef" :vid="detail?.vid || item?.vid || ''" :links="detail?.links || []" />
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Component } from 'vue';
import { ElMessage } from 'element-plus';
import {
  Refresh, Link, Close, Search, DocumentCopy, ZoomIn, PictureFilled, Download, VideoPlay,
  ArrowLeft, ArrowRight, Star, StarFilled, CircleClose,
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
import MagnetAggregateSection from './detail-sections/MagnetAggregateSection.vue';
import StreamingSourceSection from './detail-sections/StreamingSourceSection.vue';
import TrailerPlayerOverlay from './detail-sections/TrailerPlayerOverlay.vue';
import type {
  VideoDetail, VideoDetailCast, VideoDetailComment, VideoDetailCommentSegment,
  VideoDetailLink, VideoDetailPayload, VideoRankItem, WishInput, UninterestedInput,
} from '@/types';

const props = defineProps<{ visible: boolean; item?: VideoRankItem | null }>();
const emit = defineEmits<{
  close: [];
  searchVid: [vid: string];
  wishChanged: [];
  /** 不感兴趣标记变化：父面板据此即时刷新卡片角标，不必重新抓列表 */
  dislikeChanged: [change: { videoId: string; vid: string; disliked: boolean }];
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
// 候选链必须含 full：后端对 thumb/full 分别落盘，常见 thumb 超时仍是裂图远程地址、
// full 却已改写为 file:// 可用。旧链只有 thumb → 砖块灰底数字、点开大图却有图。
const thumbImgs = useImageFallbackGroup<number>((i) => {
  const t = detail.value?.thumbs?.[i];
  if (!t) return [];
  if (t.thumb === t.full) return [t.thumb];
  // full 已落盘（file://）而 thumb 还是远程时先用本地图：远程图床被墙时 onerror
  // 可能要几十秒才触发（GFW 下甚至不触发），等错误再换链就一直是灰块。
  return t.full.startsWith('file:') && /^https?:/i.test(t.thumb)
    ? [t.full, t.thumb]
    : [t.thumb, t.full];
});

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
/** 胶片条缩略图降级：与预览砖块同理，thumb 挂了要能用 full 顶上 */
const stripImgs = useImageFallbackGroup<number>((i) => {
  const it = gallery.value[i];
  if (!it) return [];
  if (it.thumb === it.full) return [it.thumb];
  return it.full.startsWith('file:') && /^https?:/i.test(it.thumb)
    ? [it.full, it.thumb]
    : [it.thumb, it.full];
});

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

/* ---------- T2 在线片源探测 + 磁力聚合搜索（P0-2 已迁出为独立 composable） ----------
   岛内实现见 ./composables/use-streaming-probe.ts 与 ./composables/use-magnet-aggregate.ts，
   模板与样式仍在本组件（第二阶段再拆子组件）。 */
const onStreamingSectionClose = (): void => { emit('close'); };
/* 预告片浮层宿主引用：仅作为无 IPC 环境（浏览器预览/探针）的回退，Esc 优先级 / 复位 */
const trailerRef = ref<InstanceType<typeof TrailerPlayerOverlay> | null>(null);

/**
 * 预览图下的「预告片」入口：脚本 3.1.2 起改为独立播放窗口。
 * 有 IPC 时交给主进程单实例 BrowserWindow（#/trailer）加载；
 * 没有 IPC（浏览器预览 / 探针 stub）时退回原内联浮层，保证不炸。
 */
async function openTrailerWindow(): Promise<void> {
  const code = String(detail.value?.vid || props.item?.vid || '').trim();
  if (!code) return;
  const winApi: any = api?.window;
  if (typeof winApi?.openTrailer !== 'function') {
    void trailerRef.value?.openTrailer();
    return;
  }
  // runAction 信封通道：信封失败与异常统一 ok:false → 回退内联浮层。
  // 此前手写信封判断触发 check:asyncstyle 基线（手写样板应归零）。
  const r = await runAction(() => winApi.openTrailer({
    code,
    links: (detail.value?.links || []).map(l => ({ url: String(l.url || ''), kind: String(l.kind || '') })),
  }), { silent: true });
  if (!r.ok) void trailerRef.value?.openTrailer();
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

/* ---------- T1b 预告片（P0-2 已迁出为独立 composable） ----------
   岛内实现见 ./composables/use-trailer-player.ts；浮层模板与 tp-* 样式仍在本组件。 */

/** 【⑯】下载状态：true=在途；对象=主进程推送的真进度（{done, percent, loaded, total}） */
const dlMap = ref<Record<string, boolean | { done: boolean; percent?: number; loaded?: number; total?: number }>>({});
/** 资源链接下载：走同一条代理通道，文件名带番号前缀避免互相覆盖 */
function downloadName(l: VideoDetailLink): string {
  const vid = String(detail.value?.vid || props.item?.vid || 'misc')
    .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40);
  const name = String(l.title && l.title !== l.host ? l.title : 'file')
    .replace(/[\\/:*?"<>|]+/g, '_').slice(0, 90);
  return `${vid}_${name}`;
}

/** 【⑯】订阅主进程网页另存进度：无 total 显示已下载 MB，有 total 显示百分比。
 *  组件可能反复挂载，监听器必须在卸载时解绑，否则每次打开详情都累积一个监听器。 */
if (api?.download?.onFileProgress) {
  const offFileProgress = api.download.onFileProgress((p) => {
    const cur = dlMap.value[p.url];
    if (typeof cur !== 'object' || cur.done) return;   // 只更新在途条目
    const percent = p.total > 0 ? Math.min(99, Math.round((p.loaded / p.total) * 100)) : undefined;
    dlMap.value = { ...dlMap.value, [p.url]: { done: false, percent, loaded: p.loaded, total: p.total } };
  });
  onBeforeUnmount(() => offFileProgress());
}

/** 按钮文案：在途且 total 已知 → 百分比；total 未知 → 已下载 MB */
function dlButtonText(url: string): string {
  const st = dlMap.value[url];
  if (typeof st === 'object' && st.percent !== undefined) return `${st.percent}%`;
  if (typeof st === 'object' && st.loaded && st.loaded > 0) return `${(st.loaded / 1024 / 1024).toFixed(1)}MB`;
  return '下载';
}

/** 在途判定：布尔 true 或进度对象未完成 */
function dlLoading(url: string): boolean {
  const st = dlMap.value[url];
  return st === true || (typeof st === 'object' && !st.done);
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

/* ---------- 不感兴趣 ----------
   与收藏互相独立：一部片子可以同时「已收藏」和「已标记不感兴趣」（两种意图不同），
   标记只影响列表角标与提示，不会自动取消收藏，也不会动「猜你喜欢」的画像数据。 */
const disliked = ref(false);
const dislikePending = ref(false);

function dislikeInput(): UninterestedInput {
  const d = detail.value;
  const it = props.item;
  return {
    videoId: d?.videoId || it?.videoId || '',
    vid: d?.vid || it?.vid || '',
    title: d?.title || it?.title || '',
  };
}

async function refreshDislikeState(): Promise<void> {
  if (!hasApi || !api?.discovery?.uninterestedHas) { disliked.value = false; return; }
  const p = dislikeInput();
  if (!p.videoId && !p.vid) { disliked.value = false; return; }
  const r = await runActionData(() => api.discovery.uninterestedHas(p), { silent: true });
  disliked.value = !!r?.has;
}

async function onToggleDislike(): Promise<void> {
  const p = dislikeInput();
  if (!p.videoId && !p.vid) {
    ElMessage.warning('这部片子没有番号/影片 ID，无法标记不感兴趣');
    return;
  }
  if (!hasApi || !api?.discovery?.uninterestedSet) {
    ElMessage.warning('当前环境不支持不感兴趣标记');
    return;
  }
  dislikePending.value = true;
  try {
    const r = await runActionData(
      () => api.discovery.uninterestedSet({ ...p, value: !disliked.value }),
      { label: disliked.value ? '撤销标记' : '标记不感兴趣' },
    );
    if (r) {
      disliked.value = !!r.has;
      ElMessage.success(r.has ? '已标记不感兴趣，各在线列表会显示标签（可再次点击撤销）' : '已撤销不感兴趣标记');
      emit('dislikeChanged', { videoId: p.videoId || '', vid: p.vid || '', disliked: !!r.has });
    }
  } finally {
    dislikePending.value = false;
  }
}

watch(() => payload.value?.detail, () => {
  void refreshWishState();
  void refreshDislikeState();
});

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
  // 【SWR】有缓存时后端秒回缓存（revalidating=true），数据其实已就绪。
  // 只有真正无数据（首屏）才进 blocking loading 骨架；刷新/命中缓存不闪骨架。
  loading.value = !payload.value;
  errorText.value = '';
  // 换片瞬间：旧 payload 属于上一部，activeDetailKey 与新 item 不符 → detail 自动回退种子；
  // 同片刷新/重开：保留旧内容避免闪烁（DISC-2）。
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
      // 缓存或实时数据到手即切到真数据；revalidating 时 detail 用缓存填充，不再空壳骨架。
      activeDetailKey.value = key;
      // 图片降级记录由 watch(() => payload.value?.detail) 统一清，不用在这里逐个 reset
      showAll.value = false;
      if (r.data.stale) {
        errorText.value = `重新获取失败，当前展示上次缓存内容：${r.data.error || '网络错误'}`;
      }
      // revalidating=true 表示后台仍在抓取，抓完会走 onDetailUpdated 静默替换。
      // 此处不设 loading，让 StateBlock 直接渲染缓存正文，FetchStateTag 显示「后台更新中」。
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

/**
 * 【SWR】后台刷新完成后，主进程静默推送新 payload。
 * 只替换「当前正在看且 key 匹配」的详情，避免用户已切到别的片时被旧推送覆盖。
 * 替换不设 loading —— 有旧数据就地更新，不闪骨架、不清滚动位置。
 */
let offDetailUpdated: (() => void) | null = null;
function subscribeDetailUpdated(): void {
  if (offDetailUpdated || !api?.discovery?.onDetailUpdated) return;
  offDetailUpdated = api.discovery.onDetailUpdated(({ payload: fresh, videoId, url }) => {
    const it = props.item;
    if (!it || !props.visible || !fresh?.detail) return;
    // 只替换当前正在看的片：用主进程回显的原始 videoId / url 与 item 比对，
    // 避免用户已切到别的片时被旧的后台推送覆盖（detail.videoId 可能被 cache key 清洗过）。
    const itemVid = (it.videoId || '').trim();
    const itemUrl = (it.detailUrl || '').trim();
    if (videoId && itemVid && videoId !== itemVid) return;
    if (url && itemUrl && url !== itemUrl) return;
    // 同一部片：静默替换，activeDetailKey 保持当前片（不闪骨架、不清滚动位置）
    payload.value = fresh;
    activeDetailKey.value = itemKeyOf(it);
    // 后台刷新失败时主进程回传 stale 缓存 → 显示失败提示（内容仍是缓存，不是骨架）
    errorText.value = fresh.stale
      ? `重新获取失败，当前展示上次缓存内容：${fresh.error || '网络错误'}`
      : '';
  });
}

function close(): void {
  lb.open = false;
  emit('close');
}

/* ---------- 键盘：Esc 关闭；大图打开时 ←/→ 翻页 ---------- */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (trailerRef.value?.isOpen()) { trailerRef.value.resetTrailer(); return; }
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
    trailerRef.value?.resetTrailer();
    // 面板关了，还在排队的图没必要继续下载（用户在看别的）
    cancelPreload();
    wished.value = false;
  }
});

// 面板开着时换片（榜单里点另一张卡）→ 重新加载
watch(() => props.item?.videoId || props.item?.vid, () => {
  if (props.visible) void load(false);
});

onMounted(() => subscribeDetailUpdated());
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  offDetailUpdated?.();
  offDetailUpdated = null;
  cancelPreload();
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

:deep(.icon-btn ) {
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
:deep(.icon-btn:hover ) {
  color: var(--window-fg);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
:deep(.icon-btn:hover .el-icon) { transform: rotate(90deg);}
:deep(.icon-btn .el-icon) { transition: transform var(--dur-base) var(--ease-spring);}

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

/* 右侧信息区：信息网格 → 数据轨，填满横向空间，不留大片空白 */
.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--sp-3);
  /* min-width: 0; */
}
/* 评分徽章：压在封面左下角（恢复重构前的呈现，进度条在低分片上像「坏了的轨道」） */
.score-badge {
  position: absolute;
  left: 0;
  bottom: 0;
  z-index: 2;
  padding: 2px 10px;
  border-radius: 0 var(--r-sm) 0 0;
  font-size: var(--fs-md);
  font-weight: var(--fw-bold);
  color: #fff;
  background: color-mix(in srgb, var(--el-color-primary) 88%, #000);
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
:deep(.sec-title) {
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
:deep(.sec-title::after) {
  content: '';
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, var(--divider-color), transparent);
}
:deep(.sec-count) {
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--window-sub-fg);
  background: var(--sidebar-hover-bg);
}
/* 预加载进度：一眼区分「正在拉图」和「图全部就位」 */
:deep(.sec-load) {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: var(--r-full);
  font-size: var(--fs-2xs);
  line-height: 15px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
:deep(.sec-hint) {
  margin: var(--sp-2) 0 0;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
}

/* 分区头：标题（带渐隐细线）与右侧操作（排序/设置）同一行 */
:deep(.sec-head) {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  margin: 0 0 var(--sp-3);
}
:deep(.sec-head .sec-title ) { flex: 1; margin: 0; }
:deep(.sec-head-ops ) { display: flex; align-items: center; gap: var(--sp-2); flex-shrink: 0; }
:deep(.mag-sort ) { width: 92px; }
:deep(.mag-sort .el-select__wrapper) { min-height: 26px; }

:deep(.mag-tags ) { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: var(--sp-3); }
:deep(.mag-tag-chip, .ss-chip) {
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
:deep(.mag-tag-chip:hover, .ss-chip:hover ) { color: var(--el-color-primary); border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent); }
:deep(.mag-tag-chip.on, .ss-chip.on) {
  color: #fff;
  background: var(--el-color-primary);
  border-color: var(--el-color-primary);
}

/* 磁力行：在原有 link-row 基础上补标签与体积 */
:deep(.mag-row ) { flex-wrap: wrap; }
:deep(.mag-size ) { color: var(--window-sub-fg); }
.mag-tags-inline { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
/* 跨岛共享：片源/磁力刷新按钮的转圈动画（子组件各自持有私有副本） */
:deep(.ss-probing .el-icon) { animation: ss-spin 1s linear infinite; }
@keyframes ss-spin { to { transform: rotate(360deg); } }

:deep(.mag-tag) {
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
:deep(.link-group ) { margin-bottom: var(--sp-3); }
:deep(.group-head) {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-bottom: var(--sp-2);
}
:deep(.group-tag) {
  padding: 1px 8px;
  border-radius: var(--r-sm);
  font-size: var(--fs-2xs);
  font-weight: var(--fw-semibold);
  border: 1px solid transparent;
}
:deep(.group-tag.t-download) {
  color: var(--fg-success);
  background: color-mix(in srgb, var(--el-color-success) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-success) 34%, transparent);
}
:deep(.group-tag.t-preview) {
  color: var(--fg-info);
  background: color-mix(in srgb, var(--el-color-info) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-info) 34%, transparent);
}
:deep(.group-tag.t-magnet) {
  color: var(--fg-warning);
  background: color-mix(in srgb, var(--el-color-warning) 14%, transparent);
  border-color: color-mix(in srgb, var(--el-color-warning) 34%, transparent);
}
:deep(.group-count ) { font-size: var(--fs-2xs); color: var(--window-muted-fg); }

:deep(.link-row) {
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
:deep(.link-row:hover) {
  border-color: color-mix(in srgb, var(--el-color-primary) 45%, transparent);
  background: color-mix(in srgb, var(--el-color-primary) 7%, transparent);
}
:deep(.link-main ) { flex: 1; min-width: 0; }
:deep(.link-title) {
  font-size: var(--fs-base);
  color: var(--window-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:deep(.link-sub) {
  margin-top: 2px;
  font-size: var(--fs-2xs);
  color: var(--window-muted-fg);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:deep(.link-sub .host ) { color: var(--window-sub-fg); }
:deep(.link-ops ) { display: flex; gap: var(--sp-2); flex-shrink: 0; }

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
:deep(.lb-root ) {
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
:deep(.lb-stage ) {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-3);
  width: 100%;
  min-height: 0;
  flex: 1 1 0;
}
:deep(.lb-frame ) {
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
:deep(.lb-img ) {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: var(--r-sm);
}
:deep(.lb-broken ) {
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
:deep(.lb-broken .el-icon) { font-size: 28px; opacity: .8;}
:deep(.lb-broken p) { margin: 0;}

/* 左右翻页：独立大热区，不再和「点空白关闭」抢手势 */
:deep(.lb-nav ) {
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
:deep(.lb-nav:hover:not(:disabled) ) {
  background: rgba(255, 255, 255, .26);
  transform: scale(1.04);
}
:deep(.lb-nav:disabled) { opacity: .3; cursor: default;}

:deep(.lb-index ) {
  flex: 0 0 auto;
  padding: 2px 12px;
  border-radius: var(--r-full);
  font-size: var(--fs-base);
  color: #fff;
  background: rgba(255, 255, 255, .16);
}
:deep(.lb-label) { flex: 0 0 auto; font-size: var(--fs-xs); color: rgba(255, 255, 255, .66);}

/* T1b 预告片内嵌播放：舞台铺满 + 遮罩互斥
   loading / error / status 全部绝对定位覆盖，任何时刻只显示一层，绝不叠加。 */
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
:deep(.lb-enter-active, .lb-leave-active) { transition: opacity var(--dur-base) var(--ease-standard);}
:deep(.lb-enter-from, .lb-leave-to) { opacity: 0;}

/* ===== 响应式（容器查询：阈值按面板实际宽度定） ===== */
@container vd (max-width: 820px) {
  .score-badge { font-size: var(--fs-sm); }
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
