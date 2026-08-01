export class MagnetService {
  public copyToClipboard(_l: string): boolean { throw new Error('TODO'); }
  public parseMagnet(_l: string): {
    hash: string; name?: string; trackers: string[]; size?: number;
  } { throw new Error('TODO'); }
  public openInDefaultClient(_l: string): boolean { throw new Error('TODO'); }
}
export const magnetService = new MagnetService();
