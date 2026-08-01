import type { IpcMain } from 'electron';

export function registerScanIpc(ipcMain: IpcMain): void {
  ipcMain.handle('scan:start', async (_event, _params: any) => {
    throw new Error('TODO: scan:start');
  });

  ipcMain.handle('scan:cancel', async () => {
    throw new Error('TODO: scan:cancel');
  });
}
