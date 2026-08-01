import { ref } from 'vue';
export function useDebounce<T extends (...args: any[]) => any>(fn: T, delay = 300) {
  const timer = ref<ReturnType<typeof setTimeout> | null>(null);
  function debounced(...args: Parameters<T>) {
    if (timer.value) clearTimeout(timer.value);
    timer.value = setTimeout(() => fn(...args), delay);
  }
  function cancel() { if (timer.value) { clearTimeout(timer.value); timer.value = null; } }
  return { debounced, cancel };
}
