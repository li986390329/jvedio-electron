export interface LogEntry {
  time: string;
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  module: string;
  message: string;
  stack?: string;
}
export class LogService {
  private static instance: LogService | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): LogService {
    if (!LogService.instance) LogService.instance = new LogService();
    return LogService.instance;
  }
  public debug(_m: string, _msg: string): void { throw new Error('TODO'); }
  public info(_m: string, _msg: string): void { throw new Error('TODO'); }
  public warn(_m: string, _msg: string): void { throw new Error('TODO'); }
  public error(_m: string, _msg: string, _e?: Error): void { throw new Error('TODO'); }
  public fatal(_m: string, _msg: string, _e?: Error): void { throw new Error('TODO'); }
  public readLogs(_l?: number, _lv?: string): LogEntry[] { throw new Error('TODO'); }
  public clearLogs(): void { throw new Error('TODO'); }
  public getLogFilePath(): string { throw new Error('TODO'); }
}
export const logService = LogService.getInstance();
