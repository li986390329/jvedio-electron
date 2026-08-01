export interface CrawlerInfo { site: string; name: string; version: string; enabled: boolean; }
export interface CrawlResult {
  success: boolean; site: string; vid?: string; title?: string; posterUrl?: string;
  bigImageUrl?: string; actors?: string[]; genres?: string[]; labels?: string[];
  series?: string; studio?: string; director?: string; releaseDate?: string;
  runtime?: number; score?: number; previewUrls?: string[];
  magnets?: { link: string; title: string; size: number }[]; error?: string;
}
export interface CrawlConfig {
  proxy?: { host: string; port: number; username?: string; password?: string };
  headers?: Record<string, string>;
  timeout?: number;
}
export class CrawlerService {
  private static instance: CrawlerService | null = null;
  private constructor() { throw new Error('TODO'); }
  public static getInstance(): CrawlerService {
    if (!CrawlerService.instance) CrawlerService.instance = new CrawlerService();
    return CrawlerService.instance;
  }
  public listSupportedSites(): CrawlerInfo[] { throw new Error('TODO'); }
  public fetch(_site: string, _q: any): Promise<CrawlResult> { throw new Error('TODO'); }
  public fetchBatch(_items: any[]): Promise<CrawlResult[]> { throw new Error('TODO'); }
  public detectSiteByVID(_v: string): string | null { throw new Error('TODO'); }
  public autoFetch(_v: string): Promise<CrawlResult> { throw new Error('TODO'); }
  public downloadImage(_u: string, _p: string): Promise<boolean> { throw new Error('TODO'); }
}
export const crawlerService = CrawlerService.getInstance();
