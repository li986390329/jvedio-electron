import type { IpcMain } from 'electron';

export function registerCrawlerIpc(ipcMain: IpcMain): void {
  ipcMain.handle('crawler:fetch', async (_event, _params: any) => {
    throw new Error('TODO: crawler:fetch');
  });

  ipcMain.handle('crawler:batch', async (_event, _params: any) => {
    throw new Error('TODO: crawler:batch');
  });
}
