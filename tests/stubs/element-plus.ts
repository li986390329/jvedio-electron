/**
 * vitest 用的 element-plus stub（node 环境）：ElMessage/ElMessageBox 记录到 __MSGS，
 * 供断言「弹了什么提示」。与 scripts/check-composables.cjs 的 stub 同一策略。
 */
const msgs: Array<{ type: string; text: string }> = [];
const push = (type: string) => (text: any) => {
  msgs.push({ type, text: String(text) });
  return { close() {} };
};
export const ElMessage = {
  success: push('success'),
  error: push('error'),
  warning: push('warning'),
  info: push('info'),
  __MSGS: msgs,
};
export const ElMessageBox = {
  confirm: () => Promise.reject(new Error('cancel')),
  prompt: () => Promise.reject(new Error('cancel')),
  alert: () => Promise.resolve(),
};
export const __MSGS = msgs;
export default { ElMessage, ElMessageBox };
