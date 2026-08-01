import { ElMessage, ElMessageBox, ElNotification } from 'element-plus';
import type { MessageParams } from 'element-plus';

export function useNotification() {
  return {
    message: {
      success: (msg: string, o?: MessageParams) => ElMessage(Object.assign({ type: 'success', message: msg }, o || {})),
      warning: (msg: string, o?: MessageParams) => ElMessage(Object.assign({ type: 'warning', message: msg }, o || {})),
      error: (msg: string, o?: MessageParams) => ElMessage(Object.assign({ type: 'error', message: msg }, o || {})),
      info: (msg: string, o?: MessageParams) => ElMessage(Object.assign({ type: 'info', message: msg }, o || {})),
    },
    confirm: (m: string, t = '提示') => ElMessageBox.confirm(m, t, { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }),
    notify: {
      success: (t: string, m?: string) => ElNotification({ type: 'success', title: t, message: m }),
      warning: (t: string, m?: string) => ElNotification({ type: 'warning', title: t, message: m }),
      error: (t: string, m?: string) => ElNotification({ type: 'error', title: t, message: m }),
      info: (t: string, m?: string) => ElNotification({ type: 'info', title: t, message: m }),
    }
  };
}
