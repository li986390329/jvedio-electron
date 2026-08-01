import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
export interface VideoItem { id: string; vid: string; title: string; poster?: string; }

export const useVideoStore = defineStore('video', () => {
  const videoList = ref<VideoItem[]>([]);
  const totalCount = ref(0);
  const page = ref(1);
  const pageSize = ref(24);
  const selectedId = ref<string>('');
  const keyword = ref('');
  const currentVideo = computed(() => videoList.value.find(v => v.id === selectedId.value) || null);
  const totalPages = computed(() => Math.max(1, Math.ceil(totalCount.value / pageSize.value)));

  function setList(list: VideoItem[], total: number) { videoList.value = list; totalCount.value = total; }
  function setPage(p: number) { page.value = p; }
  function select(id: string) { selectedId.value = id; }
  function setKeyword(kw: string) { keyword.value = kw; }
  async function loadList() { throw new Error('TODO'); }

  return { videoList, totalCount, page, pageSize, selectedId, keyword, currentVideo, totalPages, setList, setPage, select, setKeyword, loadList };
});
