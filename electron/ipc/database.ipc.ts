import type { IpcMain } from 'electron';

export function registerDatabaseIpc(ipcMain: IpcMain): void {
  ipcMain.handle('db:list', async () => {
    throw new Error('TODO: db:list');
  });

  ipcMain.handle('db:open', async (_event, _dbId: string) => {
    throw new Error('TODO: db:open');
  });

  ipcMain.handle('db:create', async (_event, _config: any) => {
    throw new Error('TODO: db:create');
  });

  ipcMain.handle('db:delete', async (_event, _dbId: string) => {
    throw new Error('TODO: db:delete');
  });
}
