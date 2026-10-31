// engine-catalog.ts：ggml 模型的清单与下载地址（官方 + 国内镜像）
//
// 纯数据表：没有进程、没有文件操作，改这里不会碰坏任何运行状态。
// 分出来的原因：模型清单是「内容」，而查找 / 探测 / 安装是「行为」，
// 混在一个 1000 行的文件里时，加一个模型要在一堆 spawn 代码中间翻。

// ========== ggml 模型目录（官方 + 国内镜像）==========

export interface ModelEntry {
  id: 'tiny' | 'base' | 'small' | 'medium'
  name: string
  sizeMB: number
  ramMB: number
  note: string
  /** huggingface 上的直链 */
  files: { label: string; url: string }[]
}

const HF_PATH = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'
const HF_MIRROR = 'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main'

function filesFor(id: string) {
  return [
    { label: 'HuggingFace 官方', url: `${HF_PATH}/ggml-${id}.bin` },
    { label: 'HF 镜像（国内快）', url: `${HF_MIRROR}/ggml-${id}.bin` },
  ]
}

/** 模型档位：默认推荐 base —— 体积/速度与准确率最平衡 */
export const MODEL_CATALOG: ModelEntry[] = [
  { id: 'tiny', name: 'tiny', sizeMB: 75, ramMB: 273, note: '最快最省，准确率低，仅试水', files: filesFor('tiny') },
  { id: 'base', name: 'base', sizeMB: 142, ramMB: 392, note: '★ 推荐：体积与准确率平衡（1050Ti 级别约 10~15 分钟/小时视频）', files: filesFor('base') },
  { id: 'small', name: 'small', sizeMB: 466, ramMB: 852, note: '更准更慢，内存占用高', files: filesFor('small') },
  { id: 'medium', name: 'medium', sizeMB: 1500, ramMB: 2386, note: '最准，但对显卡内存和时长要求高', files: filesFor('medium') },
]

export const MODEL_PAGE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/tree/main'
