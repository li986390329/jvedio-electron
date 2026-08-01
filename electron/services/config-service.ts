export class ConfigService {
  private static instance: ConfigService | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): ConfigService {
    if (!ConfigService.instance) ConfigService.instance = new ConfigService();
    return ConfigService.instance;
  }
  public get<T = any>(_k: string, _def?: T): T | undefined { throw new Error('TODO'); }
  public set(_k: string, _v: any): void { throw new Error('TODO'); }
  public getAll(): Record<string, any> { throw new Error('TODO'); }
  public migrateFromLegacy(): void { throw new Error('TODO'); }
}
export const configService = ConfigService.getInstance();
