// dialog.ipc.ts：系统文件/目录选择对话框 IPC
import type { IpcMain, BrowserWindow } from 'electron'
import { dialog } from 'electron'
import * as path from 'path'
import { ipcHandle } from '../utils/ipc-utils'

export function registerDialogIpc(ipcMain: IpcMain, getMainWindow: () => BrowserWindow | null = () => null): void {
  // 选择单个目录
  ipcHandle(ipcMain, 'dialog:openDirectory', async (_e, opts?: { title?: string; defaultPath?: string }) => {
    try {
      const win = getMainWindow()
      const result = await dialog.showOpenDialog(win as any, {
        title: opts?.title || '选择目录',
        defaultPath: opts?.defaultPath,
        properties: ['openDirectory', 'dontAddToRecent']
      })
      return { ok: !result.canceled, data: result.canceled ? null : result.filePaths[0] }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 选择多个目录
  ipcHandle(ipcMain, 'dialog:openDirectories', async (_e, opts?: { title?: string; defaultPath?: string }) => {
    try {
      const win = getMainWindow()
      const result = await dialog.showOpenDialog(win as any, {
        title: opts?.title || '选择多个目录',
        defaultPath: opts?.defaultPath,
        properties: ['openDirectory', 'multiSelections', 'dontAddToRecent']
      })
      return { ok: !result.canceled, data: result.canceled ? [] : result.filePaths }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 选择单个文件（可指定扩展名过滤）
  ipcHandle(ipcMain, 'dialog:openFile', async (_e, opts?: {
    title?: string; defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
    multi?: boolean
  }) => {
    try {
      const win = getMainWindow()
      const props: any[] = ['openFile', 'dontAddToRecent']
      if (opts?.multi) props.push('multiSelections')
      const result = await dialog.showOpenDialog(win as any, {
        title: opts?.title || '选择文件',
        defaultPath: opts?.defaultPath,
        filters: opts?.filters,
        properties: props
      })
      return {
        ok: !result.canceled,
        data: result.canceled ? (opts?.multi ? [] : null) : (opts?.multi ? result.filePaths : result.filePaths[0])
      }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })

  // 选择保存文件路径
  ipcHandle(ipcMain, 'dialog:saveFile', async (_e, opts?: {
    title?: string; defaultPath?: string; defaultName?: string;
    filters?: { name: string; extensions: string[] }[]
  }) => {
    try {
      const win = getMainWindow()
      const result = await dialog.showSaveDialog(win as any, {
        title: opts?.title || '保存文件',
        defaultPath: opts?.defaultPath
          ? path.join(opts.defaultPath, opts?.defaultName || '')
          : opts?.defaultName,
        filters: opts?.filters
      })
      return { ok: !result.canceled, data: result.canceled ? null : result.filePath }
    } catch (e: any) {
      return { ok: false, error: e?.message || String(e) }
    }
  })
}
