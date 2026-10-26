/* ============================================================
   hw-labels —— 硬件编码 / 速度档位的「类型 + 展示名」唯一真源
   ------------------------------------------------------------
   之前这组词散在四处，且**同一项的中文名各不相同**：

   | 来源 | nvenc | qsv | amf |
   |---|---|---|---|
   | `ffmpeg-service.ts` `HW_VENDOR_LABEL`（零引用的死代码） | NVIDIA NVENC | Intel 核显 QSV | AMD AMF |
   | `VideoCompressPanel.vue:253` `HW_LABEL` | NVIDIA NVENC | Intel QSV | AMD AMF |
   | `CompressDialog.vue:162` `HW_LABEL` | NVIDIA | Intel 核显 | AMD |
   | `CompressDialog.vue:163` `HWACCEL_NAME` | CUDA | QSV | D3D11VA |

   加上 `type HwVendor = 'nvenc' | 'qsv' | 'amf'` 这个联合类型本身被写了三遍
   （ffmpeg-service + 两个 .vue），等于 4 份真源。

   收口原则：**以用户当前实际看到的文案为准**（即两个 .vue 里在用的值），
   主进程那份死代码直接删除 —— 它从未显示过，删掉不改变任何可见行为。
   本文件零依赖（与 `crawlers/contract.ts` 同思路），主进程与渲染层都能引。

   注意：ffmpeg 的 `-hwaccel` 实参是**小写英文**（cuda / qsv / d3d11va），
   与本文件的展示名是两回事，那份仍在 `ffmpeg-service.ts` 的 `HWACCEL_BY_VENDOR`。
   ============================================================ */

/** 硬件编码厂商 */
export type HwVendor = 'nvenc' | 'qsv' | 'amf'

/** 编码速度档位：越快，体积越大 */
export type SpeedTier = 'fast' | 'balanced' | 'quality'

/** 厂商全名：设置页等需要完整说明的地方 */
export const HW_VENDOR_LABEL: Record<HwVendor, string> = {
  nvenc: 'NVIDIA NVENC',
  qsv: 'Intel QSV',
  amf: 'AMD AMF',
}

/** 厂商短名：弹窗里一行要放多个厂商时的紧凑写法 */
export const HW_VENDOR_SHORT: Record<HwVendor, string> = {
  nvenc: 'NVIDIA',
  qsv: 'Intel 核显',
  amf: 'AMD',
}

/** 硬解方式展示名（对应 ffmpeg `-hwaccel` 实参，实参值见 `HWACCEL_BY_VENDOR`） */
export const HWACCEL_LABEL: Record<HwVendor, string> = {
  nvenc: 'CUDA',
  qsv: 'QSV',
  amf: 'D3D11VA',
}

/** 速度档位的完整说明（按钮上的短标签直接写在模板里，不走这里） */
export const SPEED_LABELS: Record<SpeedTier, string> = {
  fast: '速度优先（体积略大）',
  balanced: '均衡',
  quality: '压缩率优先（明显更慢）',
}

/** 取展示名；未登记的厂商原样返回，不至于显示成 undefined */
export function hwVendorLabel(v: string, short = false): string {
  const t = (short ? HW_VENDOR_SHORT : HW_VENDOR_LABEL) as Record<string, string>
  return t[v] || v
}
