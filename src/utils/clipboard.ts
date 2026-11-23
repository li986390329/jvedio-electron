/**
 * 剪贴板复制统一入口：成功弹成功提示、失败降级为「手动选取」提示。
 * 此前 VideoDetailPanel 里 copyText/copyUrl/copyVid 三份同构实现，磁力岛拆出后收口于此；
 * 带自定义失败文案的调用方（copyVid 等）仍可保留自己的实现。
 */
import { ElMessage } from 'element-plus';

export async function copyText(text: string, tip = '已复制'): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
    ElMessage.success(tip);
  } catch {
    ElMessage.warning('复制失败，请手动选取');
  }
}
