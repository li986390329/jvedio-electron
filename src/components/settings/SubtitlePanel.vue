<!--
  设置页 · 字幕生成（离线）
  用途：为没有中文字幕的影片离线生成中文字幕。
  流水线：外挂字幕 → 内封字幕 → 都没有才抽音做 ASR(whisper.cpp) → 可选离线翻译 → 写 .srt

  页面按「三步就绪」组织：① 引擎 ② 模型 ③ 翻译。
  原来的若干文件路径输入框收进「高级」，默认不再打扰。
-->
<template>
  <div class="panel">
    <div class="panel-head">
      <h3>字幕生成（离线）</h3>
      <el-button :loading="checking" @click="check">重新体检</el-button>
    </div>

    <!-- ============ 总状态 ============ -->
    <div class="overall" :class="diag?.ready ? 'ok' : 'todo'">
      <el-icon :size="16"><CircleCheck v-if="diag?.ready" /><WarningFilled v-else /></el-icon>
      <span>{{ diag?.ready ? '引擎就绪，可以生成中文字幕了' : '还差几步，按下面 ①②③ 走完即可' }}</span>
    </div>

    <!-- ============ ① 引擎 ============ -->
    <div class="blk" :class="steps.engine.done ? 'done' : ''">
      <div class="blk-hd">
        <span class="step-no">1</span>
        <span class="blk-title">语音识别引擎</span>
        <el-tag v-if="steps.engine.done" type="success" size="small" effect="plain">已就绪</el-tag>
      </div>

      <div class="step-body">
        <div class="rootdir">
          <span class="rd-label">ASR 根目录</span>
          <el-input
            v-model="rootInput"
            size="small"
            placeholder="例如 D:\JveEle\jvedio-electron\whisper（留空则用内置目录）"
            @change="onRootChange"
          />
          <el-button size="small" :loading="pickingRoot" @click="pickRoot">选择目录…</el-button>
          <el-button size="small" :disabled="!rootInput" @click="clearRoot">清除</el-button>
        </div>

        <div v-if="diag?.engineExe" class="kv"><span>找到：</span><code>{{ diag.engineExe }}</code></div>
        <div v-else-if="diag?.looseZip" class="kv warnline"><span>检测到下载包：</span><code>{{ diag.looseZip }}</code></div>
        <div v-else class="kv warnline"><span>未找到 whisper-cli.exe</span></div>

        <!-- GPU 状态：这是「识别为什么这么慢」的第一答案 -->
        <div v-if="diag?.engineExe" class="gpu-box" :class="diag.gpu ? 'ok' : 'bad'">
          <div class="gpu-hd">
            <el-icon><component :is="diag.gpu ? CircleCheck : WarningFilled" /></el-icon>
            <b>{{ diag.gpu ? '已启用 GPU 加速' : '当前是纯 CPU 模式' }}</b>
          </div>
          <div class="gpu-note">{{ diag.gpuNote }}</div>
          <div v-if="diag.gpuEvidence" class="kv"><span>依据：</span><code>{{ diag.gpuEvidence }}</code></div>
          <div v-if="diag.gpu === false && diag.gpuNote" class="gpu-fix">
            用显卡：下载 <code>whisper-cublas-bin-x64.zip</code>，把里面
            <code>Release\whisper-cli.exe</code> 及同目录 dll 覆盖到 ASR 根目录。
          </div>
        </div>

        <!-- 速度旋钮：识别慢又不换显卡时，先动这两个 -->
        <div v-if="diag?.engineExe" class="tune">
          <div class="tune-row">
            <span class="tune-lb">计算线程</span>
            <el-input-number
              v-model="sub.AsrThreads" size="small" :min="0" :max="64"
              :step="1" controls-position="right" style="width:110px" @change="saveSub"
            />
            <span class="tune-hint">
              建议等于 CPU 逻辑核数 <b>{{ diag.cpuCores }}</b>（填 0 = 自动）
            </span>
          </div>
          <div class="tune-row">
            <span class="tune-lb">processors</span>
            <el-input-number
              v-model="sub.AsrProcessors" size="small" :min="1" :max="8"
              :step="1" controls-position="right" style="width:110px" @change="saveSub"
            />
            <span class="tune-hint">默认 1；核多可试 2，报错就退回 1</span>
          </div>
          <div class="tune-row">
            <span class="tune-lb">beam search</span>
            <el-switch v-model="beamOn" active-text="开(准)" inactive-text="关(快)" @change="saveSub" />
            <span class="tune-hint">
              关掉约快一倍（长音频更明显），准确率轻微下降
            </span>
          </div>
        </div>

        <div class="acts">
          <el-button v-if="!steps.engine.done && diag?.looseZip" type="primary" size="small" :loading="installing" @click="installFromDetected">
            一键安装（从下载包提取）
          </el-button>
          <el-button v-if="!steps.engine.done" size="small" :loading="pickingZip" @click="installFromPick">
            {{ diag?.looseZip ? '换个包…' : '选择预编译包…' }}
          </el-button>
          <el-button size="small" @click="openExternal(DL_PAGE)">下载页面</el-button>
          <el-button size="small" @click="openExternal(GPU_PAGE)">GPU 版下载</el-button>
          <el-button size="small" @click="revealEngine">在资源管理器中显示</el-button>
          <el-button size="small" @click="check">重新体检</el-button>
          <span v-if="installMsg" class="msg">{{ installMsg }}</span>
        </div>
      </div>
    </div>

    <!-- ============ ② 模型 ============ -->
    <div class="blk" :class="steps.model.done ? 'done' : ''">
      <div class="blk-hd">
        <span class="step-no">2</span>
        <span class="blk-title">识别模型（ggml）</span>
        <el-tag v-if="steps.model.done" type="success" size="small" effect="plain">已就绪</el-tag>
      </div>

      <div class="step-body">
        <p class="hint-line">
          模型目录：<code>{{ modelDir || '（未设置，用内置目录）' }}</code>
        </p>

        <div v-if="steps.model.done" class="kv"><span>当前：</span><code>{{ diag?.model }}</code></div>

        <el-table v-else :data="catalog" size="small" class="mtable">
          <el-table-column prop="name" label="档位" width="90">
            <template #default="{ row }"><b>{{ row.name }}</b></template>
          </el-table-column>
          <el-table-column label="体积" width="90">
            <template #default="{ row }">{{ row.sizeMB }} MB</template>
          </el-table-column>
          <el-table-column label="内存" width="90">
            <template #default="{ row }">~{{ row.ramMB }} MB</template>
          </el-table-column>
          <el-table-column prop="note" label="说明" min-width="220">
            <template #default="{ row }">
              <span v-html="row.note" />
            </template>
          </el-table-column>
          <el-table-column label="下载" width="230">
            <template #default="{ row }">
              <el-button size="small" text type="primary" @click="copyUrl(row.files[1]?.url || row.files[0]?.url)">
                复制镜像直链
              </el-button>
              <el-button size="small" text @click="openExternal(row.files[1]?.url || row.files[0]?.url)">
                打开
              </el-button>
              <el-button size="small" text @click="copyUrl(row.files[0]?.url)">官方</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div v-if="!steps.model.done" class="tipdown">
          <span>下载完把 <code>ggml-*.bin</code> 拖进上面这个目录就行，不用解压（它就是个模型文件）。</span>
        </div>
      </div>
    </div>

    <!-- ============ ③ 翻译 ============ -->
    <div class="blk" :class="steps.translate.done ? 'done' : ''">
      <div class="blk-hd">
        <span class="step-no">3</span>
        <span class="blk-title">翻译（日 → 中）</span>
        <el-tag v-if="steps.translate.done" type="success" size="small" effect="plain">已配置</el-tag>
      </div>

      <div class="step-body">
        <el-radio-group v-model="sub.TranslateBackend" size="small" class="backend-pick" @change="saveSub">
          <el-radio-button value="nllb">离线·直连（推荐）</el-radio-button>
          <el-radio-button value="command">离线·两跳</el-radio-button>
          <el-radio-button value="online">在线（免费接口）</el-radio-button>
        </el-radio-group>

        <!-- ========== 离线（直连 / 两跳） ========== -->
        <template v-if="sub.TranslateBackend === 'nllb' || sub.TranslateBackend === 'command'">
        <div v-if="steps.translate.done" class="kv"><span>命令：</span><code>{{ diag?.translateCommand }}</code></div>
        <div v-else class="kv warnline"><span>未配置：字幕会是日语原文</span></div>

        <div v-if="deviceNote" class="kv"><span>推理设备：</span><code>{{ deviceNote }}</code></div>

        <div class="acts">
          <el-button
            v-if="sub.TranslateBackend === 'nllb'" type="primary" size="small"
            :loading="settingNllb" @click="setupNllb"
          >生成直连脚本</el-button>
          <el-button
            v-else type="primary" size="small"
            :loading="settingTranslate" @click="setupTranslate"
          >生成翻译脚本并填入配置</el-button>
          <el-button size="small" @click="revealScript">查看脚本</el-button>
        </div>

        <div v-if="translateMsg" class="msg">{{ translateMsg }}</div>

        <!-- 直连：一步到位 -->
        <div v-if="sub.TranslateBackend === 'nllb'" class="cmdbox">
          <div class="cmdline">
            <span>
              模型：{{ diag?.nllbModelDir ? diag.nllbModelDir : '未安装' }}<br />
              日→中<b>一步到位</b>，不经英文中转。约 26 条/秒，整部片子约 2~3 分钟。
            </span>
          </div>
        </div>
        <!-- 两跳：argos，会丢语义 -->
        <div v-else class="cmdbox">
          <div class="cmdline"><span>终端里依次跑（只跑一次）：</span></div>
          <pre>pip install argostranslate
argospm install translate-ja_en
argospm install translate-en_zh</pre>
          <div class="cmdline">
            <span>
              argos 没有 ja→zh 直连包，只能 ja→en→zh 两跳，<b>每跳丢一次语义</b>。
              建议改用上面的「直连」。
            </span>
          </div>
        </div>
        </template>

        <!-- ========== 在线 ========== -->
        <div v-else class="onlinebox">
          <div class="kv">
            <span>提供方</span>
            <el-select v-model="sub.TranslateOnlineProvider" size="small" class="wide" @change="saveSub">
              <el-option label="MyMemory（实测可用，质量优于离线）" value="mymemory" />
              <el-option label="Google 翻译（国内需系统代理）" value="google" />
              <el-option label="LibreTranslate 实例（自建）" value="libretranslate" />
            </el-select>
          </div>
          <div class="kv">
            <span>并发路数</span>
            <el-input-number v-model="sub.TranslateOnlineConcurrency" size="small" :min="1" :max="16" @change="saveSub" />
          </div>
          <div v-if="sub.TranslateOnlineProvider === 'mymemory'" class="kv">
            <span>注册邮箱</span>
            <el-input v-model="sub.TranslateOnlineEmail" size="small" class="wide"
              placeholder="选填。填了每天额度从约 1000 词提到 5000 词" @change="saveSub" />
          </div>
          <div v-if="sub.TranslateOnlineProvider === 'libretranslate'" class="kv">
            <span>实例地址</span>
            <el-input v-model="sub.TranslateOnlineEndpoint" size="small" class="wide"
              placeholder="https://你的实例/translate" @change="saveSub" />
            <span>API Key</span>
            <el-input v-model="sub.TranslateOnlineKey" size="small" class="wide" @change="saveSub" />
          </div>
          <div class="kv">
            <span>说明</span>
            <code>
              并发 8 ≈ 14 条/秒、16 ≈ 28 条/秒。单条上限 500 字符，超长自动切段。<br />
              <b>额度按字符算：匿名 5000/天，填邮箱 5 万/天 —— 整部片子必然不够，只能翻短字幕。</b>
            </code>
          </div>
        </div>

        <!-- 已有字幕转中文：不为它重跑一遍 ASR -->
        <div class="srtfix">
          <div class="blk-title">已有字幕转中文</div>
          <div class="acts">
            <el-button type="primary" size="small" :loading="pickingSrt" @click="pickSrtFiles">选择字幕文件…</el-button>
            <el-button
              size="small" :disabled="!srtFiles.length || translatingSrt"
              :loading="translatingSrt" @click="runTranslateFiles"
            >开始翻译</el-button>
            <el-button
              v-if="srtFiles.length" size="small" :disabled="translatingSrt"
              @click="clearSrtFiles"
            >清空已选</el-button>
          </div>

          <div v-if="srtFiles.length" class="kv">
            <span>已选 {{ srtFiles.length }} 个：</span>
            <code>{{ srtFiles.map((f: string) => f.split(/[\\/]/).pop()).join('、') }}</code>
          </div>
          <div v-if="srtTotal" class="kv">
            <span>翻译进度：</span>{{ srtProgress }} / {{ srtTotal }} 条
          </div>
          <div v-if="srtLogs.length" class="logbox">
            <div v-for="(l, i) in srtLogs" :key="i" class="logline">{{ l }}</div>
          </div>
          <div v-if="srtItems.length" class="resbox">
            <div v-for="(it, i) in srtItems" :key="i" class="kv">
              <el-tag
                :type="it.ok ? 'success' : 'danger'" size="small" effect="plain"
              >{{ it.ok ? `完成 ${it.segments} 条` : '失败' }}</el-tag>
              <code>{{ it.ok ? it.output : `${it.file} — ${it.error || ''}` }}</code>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 高级 ============ -->
    <el-collapse class="adv">
      <el-collapse-item name="1">
        <template #title><span class="blk-title">识别设置（高级）</span></template>
        <el-form :model="sub" label-width="150px" class="form">
          <el-form-item label="启用字幕生成">
            <el-switch v-model="sub.Enabled" />
          </el-form-item>
          <el-form-item label="whisper-cli 路径">
            <el-input v-model="sub.AsrExePath" placeholder="留空则按上方 ASR 根目录自动查找" />
          </el-form-item>
          <el-form-item label="ggml 模型路径">
            <el-input v-model="sub.AsrModelPath" placeholder="留空则自动查找模型目录" />
          </el-form-item>
          <el-form-item label="音频语言">
            <el-input v-model="sub.Language" style="width:120px" placeholder="ja" @change="saveSub" />
            <span class="hint">默认 ja（日语）</span>
          </el-form-item>
          <el-form-item label="并发数">
            <el-input-number v-model="sub.Concurrency" :min="1" :max="4" size="small" @change="applyConcurrency" />
            <span class="hint">ASR 很吃资源，低配机建议保持 1（默认）</span>
          </el-form-item>
          <el-form-item label="抽音预处理">
            <el-switch v-model="sub.AudioPreprocess" @change="saveSub" />
            <span class="hint">响度归一 + 降噪，能提升识别率</span>
          </el-form-item>
          <el-form-item label="优先复用字幕">
            <el-switch v-model="sub.PreferExternal" @change="saveSub" />
            <span class="hint">同目录外挂字幕</span>
            <el-switch v-model="sub.PreferEmbedded" style="margin-left:12px" @change="saveSub" />
            <span class="hint">视频内封字幕流</span>
          </el-form-item>
          <el-form-item label="上下文长度">
            <el-input-number v-model="sub.AsrMaxContext" :min="-1" :max="512" size="small" @change="saveSub" />
            <span class="hint">0 = 防重复循环（推荐）；-1 = 旧行为</span>
          </el-form-item>
          <el-form-item label="输出后缀">
            <el-input v-model="sub.OutputSuffix" style="width:120px" placeholder=".zh" @change="saveSub" />
          </el-form-item>
        </el-form>
      </el-collapse-item>
    </el-collapse>

    <!-- ============ 试跑 ============ -->
    <div class="blk">
      <div class="blk-hd"><span class="blk-title">试跑一部</span></div>
      <div class="toolbar">
        <el-button :loading="running" :disabled="!sub.Enabled" @click="pickAndRun">
          选择影片并生成字幕
        </el-button>
        <span class="hint">或直接在影片上右键 →「生成中文字幕」，进度会进任务面板</span>
      </div>
      <div v-if="lastResult" class="result">
        <el-tag :type="lastResult.ok ? 'success' : 'danger'" size="small" effect="plain">
          {{ lastResult.ok ? '成功' : '失败' }}
        </el-tag>
        <span v-if="lastResult.ok">
          来源 {{ srcLabel(lastResult.source) }} · {{ lastResult.segments }} 条
          <span v-if="lastResult.translated">· 已翻译</span>
        </span>
        <span v-else>{{ lastResult.error }}</span>
        <div v-if="lastResult.output" class="p"><code>{{ lastResult.output }}</code></div>
      </div>
    </div>

    <!-- ============ 任务 ============ -->
    <div class="blk">
      <div class="blk-hd">
        <span class="blk-title">任务（{{ tasks.length }}）</span>
        <el-button size="small" :disabled="!tasks.length" @click="cancelAll">全部取消</el-button>
      </div>
      <el-table :data="tasks" size="small" height="220">
        <el-table-column prop="title" label="任务" min-width="200" show-overflow-tooltip />
        <el-table-column label="进度" width="150">
          <template #default="{ row }">
            <el-progress :percentage="Math.round(row.progress || 0)" :stroke-width="10" />
          </template>
        </el-table-column>
        <el-table-column prop="message" label="状态" min-width="180" show-overflow-tooltip />
      </el-table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { CircleCheck, WarningFilled } from '@element-plus/icons-vue';
import { useApi } from '@/composables/use-api';
import type { SubtitleConfigDefaults } from '../../../electron/services/config-service';

/** whisper.cpp releases 页面 */
const DL_PAGE = 'https://github.com/ggml-org/whisper.cpp/releases'
/** 带 CUDA 的预编译包说明 */
const GPU_PAGE = 'https://github.com/ggml-org/whisper.cpp/releases'

const props = defineProps<{ sub: SubtitleConfigDefaults }>();
const sub = props.sub;
/** 面板已自行落盘，通知父级清掉「未保存」标记 */
const emit = defineEmits<{ saved: [] }>();
const { api, hasApi } = useApi();
const st = () => api as any;

/**
 * 字幕配置即时落盘：面板里的这些开关（后端 / 输出后缀 / 在线参数 / ASR 旋钮）
 * 都只活在内存里的 subCfg 上，必须持久化才不会因为没点顶部「保存设置」而丢失。
 * 这里改完即用 config.set 整体写回，省去「每次都要重新设置」的困扰。
 */
async function saveSub(): Promise<void> {
  if (!hasApi || typeof st().config?.set !== 'function') return;
  try {
    await st().config.set('SubtitleConfig', JSON.parse(JSON.stringify(sub)));
    emit('saved');
  } catch { /* 落盘失败不阻断操作 */ }
}

const checking = ref(false);
const running = ref(false);
const installing = ref(false);
const pickingZip = ref(false);
const settingTranslate = ref(false);
const pickingRoot = ref(false);
/** ASR 根目录输入框：与 sub.AsrRoot 双向同步，改完立即落盘并体检 */
const rootInput = ref('');

const diag = ref<any>(null);
const catalog = ref<any[]>([]);
const modelDir = ref('');
const installMsg = ref('');
const translateMsg = ref('');
/** 生成脚本时顺便探测到的翻译设备结论，体检数据还没刷新时用这个 */
const setupDevice = ref<any>(null);
const deviceNote = computed(() => {
  const d = diag.value?.translateDevice || setupDevice.value
  if (!d) return ''
  const head = d.cudaReady ? '显卡' : 'CPU'
  return `${head}（CUDA 设备 ${d.devices || 0} 个）— ${d.note || ''}`
});

// ---- 已有字幕文件转中文 ----
const pickingSrt = ref(false);
const translatingSrt = ref(false);
const srtFiles = ref<string[]>([]);
const srtLogs = ref<string[]>([]);
const srtItems = ref<any[]>([]);
const srtProgress = ref(0);
const srtTotal = ref(0);
/** 事件订阅的取消函数，组件卸载时要解绑，否则会往已销毁的组件里写值 */
let stopFileLog: (() => void) | null = null;
let stopFileLine: (() => void) | null = null;

function unbindSrtEvents(): void {
  try { stopFileLog?.() } catch { /* ignore */ }
  try { stopFileLine?.() } catch { /* ignore */ }
  stopFileLog = null
  stopFileLine = null
}

function clearSrtFiles(): void {
  srtFiles.value = []
  srtItems.value = []
  srtLogs.value = []
  srtProgress.value = 0
  srtTotal.value = 0
}

async function pickSrtFiles(): Promise<void> {
  if (!hasApi || typeof st().subtitle?.pickFiles !== 'function') {
    ElMessage.warning('当前环境不支持文件选择');
    return;
  }
  pickingSrt.value = true
  try {
    const r: any = await st().subtitle.pickFiles()
    if (r?.ok && Array.isArray(r.files) && r.files.length) {
      srtFiles.value = r.files
      srtItems.value = []
      srtLogs.value = []
    }
  } finally {
    pickingSrt.value = false
  }
}

async function runTranslateFiles(): Promise<void> {
  if (!srtFiles.value.length) return
  translatingSrt.value = true
  srtLogs.value = []
  srtItems.value = []
  srtProgress.value = 0
  srtTotal.value = 0
  unbindSrtEvents()
  // 翻译过程会进「主界面任务面板」；这里同时订阅进度事件，
  // 让面板内也能实时看到日志与进度条。
  stopFileLog = st().subtitle.onFileLog((d: any) => { if (d?.message) srtLogs.value.push(String(d.message)) })
  stopFileLine = st().subtitle.onFileLine((d: any) => {
    if (d) { srtProgress.value = Number(d.done) || 0; srtTotal.value = Number(d.total) || 0 }
  })
  try {
    const r: any = await st().subtitle.translateFiles({ files: srtFiles.value })
    if (r?.ok) {
      // 已经入队：进度 / 失败原因都在任务面板看，不用守在这个小角落等。
      ElMessage.success('已加入任务队列，进度与结果见主界面底部「任务面板」')
    } else {
      srtLogs.value.push(String(r?.error || '提交失败'))
    }
  } catch (e: any) {
    srtLogs.value.push(`出错：${e?.message || e}`)
  } finally {
    translatingSrt.value = false
    unbindSrtEvents()
  }
}

onUnmounted(unbindSrtEvents)

const steps = computed(() => {
  const d = diag.value
  return {
    engine: { done: !!d?.engineExe },
    model: { done: !!d?.model },
    translate: { done: !!d?.translateCommand },
  }
})

/** beam search 开关：AsrBeam 语义是「是否关闭」，模板里取反更好读 */
const beamOn = computed({
  get: () => sub.AsrBeam !== false,
  set: (v: boolean) => { sub.AsrBeam = v },
})

function srcLabel(s: string): string {
  return ({ external: '外挂字幕', embedded: '内封字幕', asr: '语音识别' } as any)[s] || s;
}

async function check(): Promise<void> {
  if (!hasApi || typeof st().subtitle?.diagnose !== 'function') {
    ElMessage.warning('当前环境不支持字幕生成');
    return;
  }
  checking.value = true;
  try {
    const r: any = await st().subtitle.diagnose();
    diag.value = (r?.ok && r.data) ? r.data : null;
    rootInput.value = String(diag.value?.asrRoot || '');
  } finally {
    checking.value = false;
  }
}

async function loadCatalog(): Promise<void> {
  if (!hasApi || typeof st().subtitle?.models !== 'function') return;
  try {
    const r: any = await st().subtitle.models();
    catalog.value = (r?.ok && r.data?.catalog) || [];
    modelDir.value = (r?.ok && r.data?.dir) || '';
  } catch { /* ignore */ }
}

/** 写入 ASR 根目录：即时落盘 + 重新体检，用户不必先点保存 */
async function applyRoot(v: string): Promise<void> {
  if (!hasApi || typeof st().subtitle?.setPaths !== 'function') {
    sub.AsrRoot = v
    return;
  }
  try {
    const r: any = await st().subtitle.setPaths({ asrRoot: v });
    if (!r?.ok) {
      ElMessage.error(r?.error || '设置失败');
      rootInput.value = String(diag.value?.asrRoot || '');
      return;
    }
    sub.AsrRoot = v;
    rootInput.value = v;
    ElMessage.success(v ? '已按该目录查找引擎与模型' : '已恢复内置目录');
  } catch (e: any) {
    ElMessage.error('设置失败：' + (e?.message || String(e)));
  }
  await check();
}

async function onRootChange(): Promise<void> {
  await applyRoot(String(rootInput.value || '').trim());
}

async function pickRoot(): Promise<void> {
  pickingRoot.value = true;
  try {
    const r: any = await st().dialog?.openDirectory?.({
      title: '选择 whisper-cli 与 models 所在目录',
    });
    const dir = r?.data ?? null;
    if (dir) await applyRoot(String(dir));
  } catch { /* 用户取消 */ }
  finally {
    pickingRoot.value = false;
  }
}

async function clearRoot(): Promise<void> {
  await applyRoot('');
}

async function installFromDetected(): Promise<void> {
  const zipPath = diag.value?.looseZip
  if (!zipPath) return
  await doInstall(zipPath)
}

async function installFromPick(): Promise<void> {
  pickingZip.value = true;
  try {
    const r: any = await st().dialog.openFile({
      title: '选择 whisper.cpp 预编译包',
      filters: [{ name: 'whisper 预编译包', extensions: ['zip'] }],
    });
    const file = r?.data ?? null
    if (file) await doInstall(file)
  } finally {
    pickingZip.value = false;
  }
}

async function doInstall(zipPath: string): Promise<void> {
  installing.value = true;
  installMsg.value = '';
  try {
    const r: any = await st().subtitle.installEngine({ zipPath });
    if (r?.ok) {
      ElMessage.success(r?.data?.message || '引擎已安装');
      installMsg.value = r?.data?.message || '';
    } else {
      ElMessage.error(r?.error || '安装失败');
      installMsg.value = r?.error || '安装失败';
    }
  } catch (e: any) {
    ElMessage.error('安装失败：' + (e?.message || String(e)));
  } finally {
    installing.value = false;
    await check();
  }
}

async function setupTranslate(): Promise<void> {
  if (!hasApi) return;
  settingTranslate.value = true;
  translateMsg.value = '';
  try {
    const r: any = await st().subtitle.setupTranslate();
    if (r?.ok) {
      // 后端已把配置写进 ConfigService，同步回 props 让父级看到
      if (r?.data?.ok) {
        if (typeof sub.TranslateCommand === 'string') sub.TranslateCommand = r.data.command
        // 这个按钮属于离线分支，点它就是想用离线翻译；但用户如果在界面上已经
        // 切到了「在线」，不要把他刚选的后端改回去。
        if (sub.TranslateBackend !== 'online') sub.TranslateBackend = 'command'
        setupDevice.value = r?.data?.device || null
      }
      translateMsg.value = r?.data?.message || '已配置';
      // 把「离线」后端也一并落盘，免得用户点了生成脚本却没保存后端
      await saveSub();
      ElMessage.success('翻译脚本已生成，按下方命令装完 argos 即可');
    } else {
      ElMessage.error(r?.error || '生成失败');
      translateMsg.value = r?.error || '生成失败';
    }
  } catch (e: any) {
    ElMessage.error('失败：' + (e?.message || String(e)));
  } finally {
    settingTranslate.value = false;
    await check();
  }
}

const settingNllb = ref(false);

/** 生成 NLLB 直连日译中脚本（jpn_Jpan → zho_Hans，一步到位） */
async function setupNllb(): Promise<void> {
  if (!hasApi) return;
  settingNllb.value = true;
  translateMsg.value = '';
  try {
    const r: any = await st().subtitle.setupNllb?.();
    if (r?.ok) {
      if (typeof sub.TranslateCommand === 'string' && r?.data?.command) sub.TranslateCommand = r.data.command
      await saveSub();
      translateMsg.value = r?.data?.message || '已生成直连脚本';
      ElMessage.success('直连脚本已生成，日→中一步到位');
    } else {
      translateMsg.value = String(r?.error || '生成失败');
      ElMessage.error(String(r?.error || '生成失败'));
    }
  } catch (e: any) {
    ElMessage.error('失败：' + (e?.message || String(e)));
  } finally {
    settingNllb.value = false;
    await check();
  }
}

async function copyUrl(url: string): Promise<void> {
  if (!url) return;
  try {
    await navigator.clipboard.writeText(url);
    ElMessage.success('直链已复制，粘到浏览器下载');
  } catch {
    ElMessage.info(url);
  }
}

function openExternal(url: string): void {
  if (!url) return;
  st().app?.openExternal?.(url).catch(() => {});
}

async function revealEngine(): Promise<void> {
  const exe = diag.value?.engineExe || ''
  // 传空串时后端会退化为打开引擎所在目录／userData
  st().subtitle?.reveal?.(exe).catch(() => {});
}

async function revealScript(): Promise<void> {
  // 传空串时后端会退化为打开 userData 目录
  st().subtitle?.reveal?.(diag.value?.translateScript || '').catch(() => {});
}

async function loadTasks(): Promise<void> {
  if (!hasApi || typeof st().subtitle?.list !== 'function') return;
  try {
    const r: any = await st().subtitle.list();
    tasks.value = (r?.ok && Array.isArray(r.data) ? r.data : []) as any[];
  } catch { /* ignore */ }
}

const tasks = ref<any[]>([]);

async function pickAndRun(): Promise<void> {
  if (!hasApi) return;
  let file: string | null = null;
  try {
    const r: any = await st().dialog.openFile({
      title: '选择影片',
      filters: [{ name: '视频', extensions: ['mp4', 'mkv', 'avi', 'wmv', 'rmvb', 'mov', 'ts'] }],
    });
    file = r?.data ?? null;
  } catch { file = null; }
  if (!file) return;
  running.value = true;
  try {
    const r: any = await st().subtitle.generate({ videoPath: file });
    lastResult.value = r?.data ?? { ok: false, error: r?.error || '生成失败' };
    if (lastResult.value?.ok) ElMessage.success('字幕已生成');
    else ElMessage.error('生成失败：' + (lastResult.value?.error || ''));
    await loadTasks();
  } catch (e: any) {
    ElMessage.error('生成失败：' + (e?.message || String(e)));
  } finally {
    running.value = false;
  }
}

const lastResult = ref<any>(null);

async function cancelAll(): Promise<void> {
  try {
    await st().subtitle.cancel({ all: true });
    await loadTasks();
  } catch { /* ignore */ }
}

function applyConcurrency(n: number): void {
  if (!hasApi) return;
  st().subtitle.setConcurrency(Number(n) || 1).catch(() => {});
}

onMounted(() => {
  void check().then(() => { rootInput.value = String(diag.value?.asrRoot || ''); });
  void loadCatalog();
  void loadTasks();
});
</script>

<style scoped>
.panel { display: flex; flex-direction: column; }
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: var(--sp-4); margin-bottom: 12px; }
.panel-head h3 { margin: 0 0 4px; font-size: var(--fs-lg); font-weight: var(--fw-semibold); }
.panel-head .desc { margin: 0; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }

.overall {
  display: flex; align-items: center; gap: var(--sp-2); font-size: var(--fs-base);
  padding: 8px 12px; border-radius: 10px; border: 1px solid var(--divider-color);
}
.overall.ok { color: var(--el-color-success); border-color: var(--el-color-success-light-7); background: var(--el-color-success-light-9); }
.overall.todo { color: var(--el-color-warning); border-color: var(--el-color-warning-light-7); background: var(--el-color-warning-light-9); }

.blk { border: 1px solid var(--divider-color); border-radius: 10px; padding: 10px 12px; margin-top: 12px; }
.blk.done { border-color: var(--el-color-success-light-7); }
.blk-hd { display: flex; align-items: center; gap: var(--sp-2); margin-bottom: 10px; }
.blk-title { font-size: var(--fs-base); font-weight: var(--fw-semibold); }
.step-no {
  width: 20px; height: 20px; border-radius: 50%; display: inline-flex;
  align-items: center; justify-content: center; font-size: var(--fs-sm);
  background: var(--el-color-primary); color: #fff; flex-shrink: 0;
}
.blk.done .step-no { background: var(--el-color-success); }
.step-body { padding-left: 28px; }
.hint-line { margin: 0 0 8px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.7; }
.rootdir { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin: 2px 0 10px; }
.rd-label { font-size: var(--fs-sm); color: var(--window-sub-fg); flex-shrink: 0; }
.rootdir :deep(.el-input) { flex: 1 1 220px; min-width: 160px; }
.kv { font-size: var(--fs-sm); color: var(--window-muted-fg); margin: 4px 0; word-break: break-all; }
.kv.warnline { color: var(--el-color-warning); }
.acts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); margin-top: 8px; }
.msg { font-size: var(--fs-sm); color: var(--el-color-success); margin-left: 8px; }

/* GPU 状态卡：识别慢的时候，第一眼就告诉他卡在哪 */
.gpu-box {
  margin: 8px 0 4px; padding: 8px 10px; border-radius: 8px; font-size: var(--fs-sm); line-height: 1.7;
  border: 1px solid var(--divider-color); background: var(--el-fill-color-lighter);
}
.gpu-box.ok { border-color: var(--el-color-success); }
.gpu-box.bad { border-color: var(--el-color-warning); }
.gpu-hd { display: flex; align-items: center; gap: 6px; }
.gpu-hd .el-icon { font-size: var(--fs-md); }
.gpu-box.ok .gpu-hd .el-icon { color: var(--el-color-success); }
.gpu-box.bad .gpu-hd .el-icon { color: var(--el-color-warning); }
.gpu-note { margin-top: 2px; color: var(--window-muted-fg); word-break: break-all; }
.gpu-fix { margin-top: 6px; color: var(--window-sub-fg); }
.gpu-fix code { background: var(--el-fill-color); padding: 0 4px; border-radius: 3px; }

/* 速度旋钮 */
.tune {
  margin: 8px 0 2px; padding: 8px 10px; border-radius: 8px; font-size: var(--fs-sm);
  border: 1px solid var(--divider-color); background: var(--el-fill-color-lighter);
}
.tune-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 4px 0; }
.tune-lb { width: 78px; flex: 0 0 auto; color: var(--window-sub-fg); }
.tune-hint { color: var(--window-muted-fg); line-height: 1.6; }
.tune-hint b { color: var(--el-color-primary); }
.backend-pick { margin: 4px 0 10px; }
.onlinebox {
  margin: 6px 0 2px; padding: 10px; border-radius: 8px; font-size: var(--fs-sm);
  border: 1px solid var(--divider-color); background: var(--el-fill-color-lighter);
  display: flex; flex-direction: column; gap: 6px;
}
.onlinebox .kv { align-items: flex-start; }
.onlinebox .kv > span:first-child { flex: 0 0 72px; }
.onlinebox code { line-height: 1.7; }
.kv .el-select, .kv .el-input { flex: 1 1 auto; min-width: 120px; }
.wide { flex: 1 1 auto; }
.mtable { margin-top: 6px; }
.tipdown { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-top: 8px; line-height: 1.7; }
.cmdbox { margin-top: 10px; border: 1px solid var(--divider-color); border-radius: 8px; padding: 8px 10px; background: var(--el-fill-color-lighter); }
.cmdline { font-size: var(--fs-sm); color: var(--window-muted-fg); margin: 2px 0; }
.cmdbox pre { margin: 6px 0; font-size: var(--fs-sm); color: var(--window-sub-fg); }

/* 「已有字幕转中文」区块 */
.srtfix { margin-top: 12px; border: 1px solid var(--divider-color); border-radius: 8px; padding: 10px; background: var(--el-fill-color-lighter); }
.logbox {
  margin-top: 8px; max-height: 160px; overflow: auto;
  border: 1px solid var(--divider-color); border-radius: 6px;
  background: var(--el-fill-color); padding: 6px 8px;
}
.logline { font-size: var(--fs-sm); color: var(--window-sub-fg); line-height: 1.7; white-space: pre-wrap; }
.resbox { margin-top: 8px; display: flex; flex-direction: column; gap: var(--sp-1); }
.resbox .kv { align-items: center; }

.adv { margin-top: 12px; }
.form { max-width: 780px; }
.hint { font-size: var(--fs-sm); color: var(--window-muted-fg); margin-left: 8px; }
.hint.block { display: block; margin: 6px 0 0; line-height: 1.6; }
.env { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
.msgs { margin: 8px 0 0; padding-left: 18px; font-size: var(--fs-sm); color: var(--el-color-danger); line-height: 1.7; }
.paths { margin-top: 8px; font-size: var(--fs-sm); color: var(--window-muted-fg); }
.p { margin-top: 4px; word-break: break-all; }
.warn, .result { display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; font-size: var(--fs-sm); color: var(--window-muted-fg); line-height: 1.6; }
.result { flex-direction: column; }
.toolbar { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; }
</style>
