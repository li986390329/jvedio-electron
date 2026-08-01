import { defineStore } from 'pinia';
import { ref } from 'vue';

export const useSettingsStore = defineStore('settings', () => {
  const config = ref<Record<string, any>>({});
  const activeTab = ref('general');
  const isDirty = ref(false);

  function setConfig(key: string, value: any) { config.value[key] = value; isDirty.value = true; }
  function setAllConfig(cfg: Record<string, any>) { config.value = { ...cfg }; }
  async function load() { throw new Error('TODO'); }
  async function save() { throw new Error('TODO'); }

  return { config, activeTab, isDirty, setConfig, setAllConfig, load, save };
});
