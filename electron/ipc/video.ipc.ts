import type { IpcMain } from 'electron';

export function registerVideoIpc(ipcMain: IpcMain): void {
  ipcMain.handle('video:list', async (_event, _params: any) => {
    throw new Error('TODO: video:list');
  });

  ipcMain.handle('video:get', async (_event, _id: string) => {
    throw new Error('TODO: video:get');
  });

  ipcMain.handle('video:update', async (_event, _id: string, _data: any) => {
    throw new Error('TODO: video:update');
  });

  ipcMain.handle('video:delete', async (_event, _id: string) => {
    throw new Error('TODO: video:delete');
  });

  ipcMain.handle('video:insert', async (_event, _data: any) => {
    throw new Error('TODO: video:insert');
  });
}
