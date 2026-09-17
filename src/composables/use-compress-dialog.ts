/**
 * 压缩对话框的全局控制器
 * ------------------------------------------------------------
 * 右键菜单在 VideoCard 里触发、对话框只需要存在一个实例（挂在 MainView），
 * 因此用模块级响应式状态做中介，避免在每张卡片里都挂一个 dialog。
 */
import { ref } from 'vue';

export interface CompressCandidate {
  DataID: number;
  VID?: string;
  Title?: string;
  /** 影片完整路径（必填，ffmpeg 直接吃这个） */
  Path: string;
  Size?: number;
}

const visible = ref(false);
const candidates = ref<CompressCandidate[]>([]);

export function useCompressDialog() {
  return {
    visible,
    candidates,
    open(list: CompressCandidate[]): void {
      const items = (list || []).filter(x => x && x.Path);
      if (!items.length) return;
      candidates.value = items;
      visible.value = true;
    },
    close(): void { visible.value = false; },
  };
}
