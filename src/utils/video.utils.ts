/**
 * Video 数据工具类（对应原版 Jvedio Helpers/VideoUtils.cs 部分）
 * 用于：UI 展示辅助、原始 Video 数据 -> VideoItemDetail 转换、标签判断等
 */
import type { Video, MetaData, MetadataVideo } from '@/types/video';
import type { VideoItemDetail } from '@/types';
import { TAG_ID_TRANSLATED, TAG_ID_HD } from '@/types/common';
import { parseImageUrls, coverUrl, thumbUrl } from '@/utils/image.utils';

export const VideoUtils = {
  /**
   * 把 SQL 返回的原始 Video(flat join) 转成 UI 用的 VideoItemDetail
   * 缺失字段提供安全默认值
   */
  toViewModel(v?: Partial<Video> & Record<string, any> | null): VideoItemDetail {
    const Id = Number(v?.DataID ?? v?.id ?? v?.Id ?? 0);
    const code = String(v?.VID ?? v?.Code ?? v?.code ?? '').trim();
    const actors: string[] =
      (v?.ActorList as any) ||
      (v?.ActorNames ? String(v.ActorNames).split(/[,，、;；\/\s]+/).filter(Boolean) : []) ||
      [];
    const genres: string[] =
      (v?.GenreList as any) ||
      (v?.Genre ? String(v.Genre).split(/[,，、;；\/\s]+/).filter(Boolean) : []) ||
      [];
    const labels: string[] =
      (v?.LabelList as any) ||
      (v?.Label ? String(v.Label).split(/[,，、;；\/\s]+/).filter(Boolean) : []) ||
      [];
    const tags: number[] =
      v?.TagIDs
        ? String(v.TagIDs)
            .split(/[,，;；\s]+/)
            .map(Number)
            .filter(n => !isNaN(n))
        : [];

    // ImageUrls 是 JSON：{ bigimage, smallimage, actress, actor,
    //                     bigimage_local, smallimage_local, actor_local }
    // 【P0 修复】先取本地落盘路径（*_local），本地没有再回退远程 URL
    let pic = '';
    let smallPic = '';
    const rawUrls = v?.BigPicUrl || v?.bigPic || v?.ImageUrls || '';
    if (rawUrls && typeof rawUrls === 'string' && rawUrls.startsWith('{')) {
      const o = parseImageUrls(rawUrls);
      pic = coverUrl(o) || (Array.isArray(o.actress) ? String(o.actress[0] || '') : '');
      smallPic = thumbUrl(o);
    } else {
      pic = typeof rawUrls === 'string' ? rawUrls : '';
    }
    if (!smallPic) smallPic = v?.SmallPicUrl || v?.smallPic || pic;

    let size: number | undefined = v?.Size;
    if (typeof size !== 'number') size = Number(size) || undefined;
    let duration: number | undefined = v?.Duration;
    if (typeof duration !== 'number') duration = Number(duration) || undefined;

    return {
      Id,
      DataID: Id,
      Code: code,
      VID: code,
      Title: v?.Title || v?.title || '',
      Title2: v?.Title2 || '',
      BigPicUrl: pic as string,
      SmallPicUrl: smallPic as string,
      ActorList: actors,
      Director: v?.Director || '',
      Studio: v?.Studio || '',
      Publisher: v?.Publisher || '',
      GenreList: genres,
      Series: v?.Series || '',
      LabelList: labels,
      // 评分统一用 5 分制：10 分制数据除以 2，夹到 0~5
      // 刮削评分(Rating 0~10)为 0/空时回退用户评分(Grade 0~5)，保证展示与数据源一致
      Rating: (() => {
        const raw = Number(v?.Rating) || Number(v?.Grade) || 0;
        if (isNaN(raw)) return 0;
        const scaled = raw > 5 ? raw / 2 : raw;
        return clamp(scaled, 0, 5);
      })(),
      Grade: clamp(v?.Grade || 0, 0, 5),
      // IsFavorite 优先级：显式 IsFavorite 字段 > FavoriteCount>0 > Grade>=4（兼容老数据）
      IsFavorite: !!(
        (typeof v?.IsFavorite === 'boolean' ? v.IsFavorite : Number(v?.IsFavorite ?? 0) > 0) ||
        (Number(v?.FavoriteCount ?? 0) > 0) ||
        (Number(v?.Grade ?? 0) >= 4)
      ),
      Watched: !!(v?.Watched ?? (v?.ViewCount ? v.ViewCount > 0 : false)),
      Progress: v?.Progress ? Number(v.Progress) : undefined,
      Size: size,
      Duration: duration,
      ReleaseDate: v?.ReleaseDate,
      ReleaseYear: v?.ReleaseYear,
      Path: v?.Path || '',
      VideoType: v?.VideoType,
      HasSubtitleCn: tags.includes(TAG_ID_TRANSLATED) || !!v?.HasSubtitleCn || labels.some(l => /中字|翻译|字幕/i.test(l)),
      IsHD: tags.includes(TAG_ID_HD) || !!v?.IsHD,
      ViewCount: v?.ViewCount || 0,
      CreateDate: v?.FirstScanDate || v?.CreateDate || '',
      MagnetCount: v?.MagnetCount || 0,
      HideSync: Number(v?.HideSync ?? 0) || 0,
      raw: v as any,
    };
  },

  /** 批量转换 */
  toViewModelList(list: any[] | null | undefined): VideoItemDetail[] {
    if (!Array.isArray(list)) return [];
    return list.map(i => VideoUtils.toViewModel(i));
  },

  /** 判断是否含中字标签（用于卡片"中字"戳） */
  hasCnSubtitle(v: VideoItemDetail): boolean {
    return !!v.HasSubtitleCn;
  },

  /** 字节 -> 人类可读（B/KB/MB/GB） */
  formatBytes(b?: number): string {
    if (!b || b <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0; let n = b;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
  },

  /** 分钟 -> H:MM / MMm */
  formatDuration(mins?: number): string {
    if (!mins || mins <= 0) return '—';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}` : `${m}m`;
  },
};

function clamp(n: number, min: number, max: number): number {
  if (isNaN(n)) return min;
  return Math.max(min, Math.min(max, n));
}
