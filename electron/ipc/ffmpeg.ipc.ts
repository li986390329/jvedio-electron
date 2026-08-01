import type { IpcMain } from 'electron';

export function registerFfmpegIpc(ipcMain: IpcMain): void {
  ipcMain.handle('ffmpeg:screenshot', async (_event, _params: any) => {
    throw new Error('TODO: ffmpeg:screenshot');
  });

  ipcMain.handle('ffmpeg:gif', async (_event, _params: any) => {
    throw new Error('TODO: ffmpeg:gif');
  });

  ipcMain.handle('ffmpeg:info', async (_event, _filePath: string) => {
    throw new Error('TODO: ffmpeg:info');
  });
}
