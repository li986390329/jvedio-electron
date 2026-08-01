import { defineStore } from 'pinia';
import { ref, computed } from 'vue';

export const useUiStore = defineStore('ui', () => {
  const darkMode = ref(false);
  const sideBarWidth = ref(200);
  const viewMode = ref(0);
  const cardWidth = ref(200);
  const language = ref(0);
  const scrollSpeedFactor = ref(1.5);
  const sideBarStyle = computed(() => ({ width: sideBarWidth.value + 'px', minWidth: sideBarWidth.value + 'px' }));

  function toggleDark() { darkMode.value = !darkMode.value; }
  function setSideBarWidth(w: number) { sideBarWidth.value = Math.max(120, Math.min(500, w)); }
  function setViewMode(m: number) { viewMode.value = m; }

  return { darkMode, sideBarWidth, viewMode, cardWidth, language, scrollSpeedFactor, sideBarStyle, toggleDark, setSideBarWidth, setViewMode };
});
