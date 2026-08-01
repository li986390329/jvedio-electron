import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
export interface DatabaseItem { Id: string; Name: string; DataType: number; }

export const useDatabaseStore = defineStore('database', () => {
  const databases = ref<DatabaseItem[]>([]);
  const currentDbId = ref<string>('');
  const currentDatabase = computed(() => databases.value.find(db => db.Id === currentDbId.value) || null);

  function setDatabases(list: DatabaseItem[]) { databases.value = list; }
  function selectDatabase(dbId: string) { currentDbId.value = dbId; }
  async function loadDatabases() { throw new Error('TODO'); }

  return { databases, currentDbId, currentDatabase, setDatabases, selectDatabase, loadDatabases };
});
