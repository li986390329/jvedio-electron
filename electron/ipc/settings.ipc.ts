import type { IpcMain } from 'electron';

export function registerSettingsIpc(ipcMain: IpcMain): void {
  ipcMain.handle('config:get', async (_event, _key: string) => {
    throw new Error('TODO: config:get');
  });

  ipcMain.handle('config:set', async (_event, _key: string, _value: any) => {
    throw new Error('TODO: config:set');
  });

  ipcMain.handle('config:getAll', async () => {
    throw new Error('TODO: config:getAll');
  });

  ipcMain.handle('magnet:copy', async (_event, _magnetLink: string) => {
    throw new Error('TODO: magnet:copy');
  });

  ipcMain.handle('task:list', async () => {
    throw new Error('TODO: task:list');
  });

  ipcMain.handle('task:cancel', async (_event, _taskId: string) => {
    throw new Error('TODO: task:cancel');
  });

  ipcMain.handle('task:restart', async (_event, _taskId: string) => {
    throw new Error('TODO: task:restart');
  });
}
