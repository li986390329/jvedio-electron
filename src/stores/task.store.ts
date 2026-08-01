import { defineStore } from 'pinia';
import { ref } from 'vue';
export interface TaskInfo { id: string; name: string; type: string; progress: number; state: number; createTime: string; }

export const useTaskStore = defineStore('task', () => {
  const tasks = ref<TaskInfo[]>([]);
  const showTaskPanel = ref(false);
  function setTasks(list: TaskInfo[]) { tasks.value = list; }
  function togglePanel() { showTaskPanel.value = !showTaskPanel.value; }
  async function loadTasks() { throw new Error('TODO'); }
  return { tasks, showTaskPanel, setTasks, togglePanel, loadTasks };
});
