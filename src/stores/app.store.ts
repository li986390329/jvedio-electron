import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useAppStore = defineStore('app', () => {
  const isLoading = ref(false);
  const appVersion = ref('0.1.0');
  const appReady = ref(false);
  const hasLegacyData = ref(false);

  function setLoading(val: boolean) { isLoading.value = val; }
  function markReady() { appReady.value = true; }

  return { isLoading, appVersion, appReady, hasLegacyData, setLoading, markReady };
});
