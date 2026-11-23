/**
 * use-ffmpeg-tasks —— 详情页 ffmpeg 生成/任务块（P1-1 从 DetailsView.vue 原样迁出）
 * ----------------------------------------------------------------------------
 * 职责：ffmpeg 环境自检、截图/GIF 后台任务（提交 → task.list 轮询 → 完成回调）、
 *       压缩/截断对话框入口（对话框本体挂在 App.vue，经模块级单例控制器打开）。
 *
 * 注入契约：
 *   currentVideo —— 当前影片 ref（用到 Path/DataID/Code/Title/Size）
 *   dataId       —— 本地库 DataID computed
 *   imageMode    —— 图片模式 ref（生成完成后切到 截图=2 / 动图=3）
 *   curThumbIdx  —— 缩略图选中格 ref（完成后归零）
 *   refreshImages —— 生成完成后的图片刷新钩子（DetailsView.loadImages）
 *
 * 行为保真：ffmpegOk 三态（null 未检测 / true / false）、任务从列表消失视为结束、
 * 8 次 miss 判定、15 分钟超时——全部为原实现逐行搬运。
 */
import { computed, ref, type Ref } from 'vue';
import { ElMessage } from 'element-plus';
import { useApi } from '@/composables/use-api';
import { runAction, runActionData } from '@/composables/use-async-action';
import { useCompressDialog } from '@/composables/use-compress-dialog';
import { useTrimDialog } from '@/composables/use-trim-dialog';

export interface FfmpegTasksOptions {
  currentVideo: Ref<any>;
  dataId: Ref<any>;
  imageMode: Ref<number>;
  curThumbIdx: Ref<number>;
  /** 图片仓库 ref（成功提示里要报「生成了几张截图」） */
  images: Ref<{ screenshot: string[]; gif: string }>;
  refreshImages: () => Promise<void> | void;
}

export function useFfmpegTasks(opts: FfmpegTasksOptions) {
  const currentVideo = opts.currentVideo;
  const dataId = opts.dataId;
  const imageMode = opts.imageMode;
  const curThumbIdx = opts.curThumbIdx;
  const { api, hasApi } = useApi();
  const compressDlg = useCompressDialog();
  const trimDlg = useTrimDialog();

  /** null = 还没检测过；true = 可用；false = 不可用 */
  const ffmpegOk = ref<boolean | null>(null);
  /** 当前本页发起的后台任务类型；'' = 空闲 */
  const ffBusy = ref<'' | 'screenshot' | 'gif'>('');
  const ffProgress = ref(0);
  const ffMessage = ref('');
  /** 轮询句柄：换影片 / 卸载时必须清掉，否则会一直打 IPC */
  let ffTimer: ReturnType<typeof setInterval> | null = null;

  const canRunFf = computed(() =>
    !!currentVideo.value?.Path && ffmpegOk.value !== false && ffBusy.value === '');

  /** 当前影片作为任务候选（压缩/截断对话框需要 DataID + Path + 展示信息） */
  function ffCandidate(): { DataID: number; VID: string; Title: string; Path: string; Size: number }[] {
    const v = currentVideo.value;
    return [{
      DataID: Number(v?.DataID ?? v?.Id) || 0,
      VID: String(v?.Code || ''),
      Title: String(v?.Title || ''),
      Path: String(v?.Path || ''),
      Size: Number(v?.Size) || 0,
    }];
  }

  /** 首次用到时做一次环境自检；不可用直接给出可操作的提示，而不是让 ffmpeg 静默失败 */
  async function ensureFfmpeg(): Promise<boolean> {
    if (ffmpegOk.value === false) {
      ElMessage.error('未检测到 ffmpeg，请在「设置 → 通用」中配置 ffmpeg 路径');
      return false;
    }
    if (ffmpegOk.value === true) return true;
    if (!hasApi || !api?.ffmpeg?.check) return true;
    // 两种失败要分开处理：主进程明确回「不可用」→ 提示并拦下操作；
    // 自检接口本身抛了（环境没起来）→ 不阻断用户，ffmpegOk 留 null 下次再试。
    let unreachable = false;
    const d = await runActionData(() => api.ffmpeg.check(), {
      silent: true,
      onError: (_msg, kind) => { unreachable = kind === 'throw'; },
    });
    if (unreachable) return true;
    ffmpegOk.value = !!d?.ok;
    if (!ffmpegOk.value) {
      ElMessage.error('ffmpeg 不可用：' + (d?.error || '未检测到'));
      return false;
    }
    return true;
  }

  function stopFfPoll(): void {
    if (ffTimer) { clearInterval(ffTimer); ffTimer = null; }
  }

  /** ffmpeg 类动作结束后的状态复位（成功与失败都走这里，替代 finally 里的三行） */
  function resetFf(): void {
    ffBusy.value = '';
    ffProgress.value = 0;
    ffMessage.value = '';
  }

  /**
   * 轮询后台任务直到结束。
   * 任务从列表消失也视为结束 —— 只有已完成/失败/取消的任务才会被「清空已完成」清掉。
   */
  function trackTask(taskId: string, label: string): Promise<{ ok: boolean; msg: string }> {
    return new Promise((resolve) => {
      let miss = 0;
      const MAX_MISS = 8;                       // 连续 8 次查不到（约 6s）判定为已结束
      const deadline = Date.now() + 15 * 60 * 1000;
      ffProgress.value = 0;
      ffMessage.value = `${label}中…`;
      stopFfPoll();
      ffTimer = setInterval(async () => {
        try {
          if (Date.now() > deadline) { stopFfPoll(); resolve({ ok: false, msg: '任务超时' }); return; }
          const r: any = await api.task.list();
          const t = (r?.data || []).find((x: any) => String(x?.id) === String(taskId));
          if (!t) {
            miss += 1;
            if (miss >= MAX_MISS) { stopFfPoll(); resolve({ ok: true, msg: '' }); }
            return;
          }
          miss = 0;
          ffProgress.value = Math.max(0, Math.min(100, Number(t.progress) || 0));
          ffMessage.value = String(t.message || `${label}中…`);
          const st = Number(t.status);
          if (st >= 2) {
            stopFfPoll();
            // 状态 2=完成 3=失败 4=取消；部分任务不带 success 字段，只要不是 3/4 就算成功
            resolve({ ok: st === 2 && t.success !== false, msg: String(t.message || '') });
          }
        } catch { /* 单次查询失败忽略，等下一次 */ }
      }, 800);
    });
  }

  /** 生成截图：提交后台任务 → 轮询进度 → 完成后刷新并自动切到「截图」 */
  async function onGenerateScreenshots(): Promise<void> {
    if (ffBusy.value) return;
    const videoPath = String(currentVideo.value?.Path || '');
    if (!videoPath) { ElMessage.warning('该影片没有本地文件路径，无法生成截图'); return; }
    if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
    if (!(await ensureFfmpeg())) return;
    ffBusy.value = 'screenshot';
    const submitted = await runAction(() => api.ffmpeg.screenshotTask({
      dataId: dataId.value,
      videoPath,
    }), { label: '截图任务提交' });
    if (!submitted.ok) { resetFf(); return; }

    // 拿不到 taskId 就别去轮询了 —— 空 ID 会让 trackTask 一直查不到，8 次 miss 后被当成「已完成」
    const taskId = submitted.data?.taskId;
    if (!taskId) { ElMessage.error('截图任务提交失败：未拿到任务 ID'); resetFf(); return; }
    const res = await trackTask(taskId, '生成截图');
    await opts.refreshImages();
    if (res.ok) {
      imageMode.value = 2;
      curThumbIdx.value = 0;
      ElMessage.success(`截图已生成（${(opts.images.value.screenshot || []).length} 张）`);
    } else {
      ElMessage.error('生成截图失败：' + (res.msg || '未知错误'));
    }
    resetFf();
  }

  /** 生成 GIF 动图：同上，完成后自动切到「动图」 */
  async function onGenerateGif(): Promise<void> {
    if (ffBusy.value) return;
    const videoPath = String(currentVideo.value?.Path || '');
    if (!videoPath) { ElMessage.warning('该影片没有本地文件路径，无法生成动图'); return; }
    if (!hasApi) { ElMessage.info('当前环境不支持'); return; }
    if (!(await ensureFfmpeg())) return;
    ffBusy.value = 'gif';
    const submitted = await runAction(() => api.ffmpeg.gifTask({
      dataId: dataId.value,
      videoPath,
    }), { label: 'GIF 任务提交' });
    if (!submitted.ok) { resetFf(); return; }

    const taskId = submitted.data?.taskId;
    if (!taskId) { ElMessage.error('GIF 任务提交失败：未拿到任务 ID'); resetFf(); return; }
    const res = await trackTask(taskId, '生成动图');
    await opts.refreshImages();
    if (res.ok) {
      imageMode.value = 3;
      curThumbIdx.value = 0;
      ElMessage.success('GIF 动图已生成');
    } else {
      ElMessage.error('生成动图失败：' + (res.msg || '未知错误'));
    }
    resetFf();
  }

  function onCompress(): void {
    if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法压缩'); return; }
    compressDlg.open(ffCandidate());
  }

  function onTrim(): void {
    if (!currentVideo.value?.Path) { ElMessage.warning('该影片没有本地文件路径，无法截断'); return; }
    trimDlg.open(ffCandidate());
  }

  return {
    ffmpegOk, ffBusy, ffProgress, ffMessage, canRunFf,
    stopFfPoll, ffCandidate,
    onGenerateScreenshots, onGenerateGif, onCompress, onTrim,
  };
}
