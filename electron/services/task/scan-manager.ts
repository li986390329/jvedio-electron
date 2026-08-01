export interface ScanProgress { current: number; total: number; message: string; currentFile?: string; }
export class ScanManager {
  private static instance: ScanManager | null = null;
  private running = false;
  private constructor() {}
  public static getInstance(): ScanManager {
    if (!ScanManager.instance) ScanManager.instance = new ScanManager();
    return ScanManager.instance;
  }
  public isRunning(): boolean { return this.running; }
  public start(_p: any): Promise<void> { throw new Error('TODO'); }
  public cancel(): void { throw new Error('TODO'); }
}
export const scanManager = ScanManager.getInstance();
