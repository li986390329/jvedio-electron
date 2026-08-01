export interface ScanConfig {
  dbId: string;
  dataType: number;
  scanPaths: string[];
  includeExt: string[];
  excludePatterns: string[];
  useUSN?: boolean;
}
export interface ScanResult {
  totalFound: number; newAdded: number; updated: number;
  skipped: number; failed: number; duration: number;
}
export class ScanService {
  public validatePath(_p: string): boolean { throw new Error('TODO'); }
  public enumerateFiles(_sp: string[], _ext: string[]): string[] { throw new Error('TODO'); }
  public enumerateFilesUSN(_dr: string, _ext: string[]): string[] { throw new Error('TODO'); }
  public detectSegmentedVideos(_f: string[]): Map<string, string[]> { throw new Error('TODO'); }
  public processFile(_fp: string, _db: string): any { throw new Error('TODO'); }
  public run(_c: ScanConfig): Promise<ScanResult> { throw new Error('TODO'); }
}
export const scanService = new ScanService();
