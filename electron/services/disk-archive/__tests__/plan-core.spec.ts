/**
 * disk-archive/plan-core 纯函数语义锁：
 * 番号命名回退 / 分段后缀规范化 / 字幕·nfo 关联挑选 / 冲突 _1 消解 / 跨盘判定。
 * 全部纯内存，不碰 fs（存在性探测注入）。
 */
import { describe, it, expect } from 'vitest';
import path from 'path';
import {
  buildFilmBaseName,
  canonicalSegmentSuffix,
  pickRelatedFiles,
  videoTargetPath,
  sidecarTargetPath,
  resolveConflicts,
  isCrossDrive,
  buildFilmMoves,
  renderArchiveDir,
  ARCHIVE_PRESETS,
} from '../plan-core';

const opts = (over: Partial<Parameters<typeof buildFilmMoves>[0]['options']> = {}) => ({
  targetDir: 'D:/Archive',
  dirTemplate: '{VID}',
  includeSubtitles: true,
  includeNfo: true,
  includeImageDirs: true,
  cleanEmptySourceDirs: false,
  migratePlayback: true,
  ...over,
});

describe('buildFilmBaseName', () => {
  it('默认模板 {VID}：番号直出', () => {
    expect(buildFilmBaseName({ vid: 'ABC-123', originalName: 'x.mp4' })).toBe('ABC-123');
  });
  it('番号缺失回退原文件名（去扩展名）', () => {
    expect(buildFilmBaseName({ vid: '', originalName: '我的电影 final.mp4' })).toBe('我的电影 final');
  });
  it('模板渲染空结果时兜底原文件名，绝不产生空名', () => {
    expect(buildFilmBaseName({ template: '{Director}', vid: '', originalName: 'abc.mp4' })).toBe('abc');
  });
  it('非法字符被清理', () => {
    expect(buildFilmBaseName({ vid: 'A/B:C*D' as any, originalName: 'x.mp4' })).toBe('A_B_C_D');
  });
});

describe('canonicalSegmentSuffix', () => {
  it('各类分段写法统一为 -CD{n}', () => {
    expect(canonicalSegmentSuffix('ABC-123-cd2.mp4')).toBe('-CD2');
    expect(canonicalSegmentSuffix('ABC-123_2.mp4')).toBe('-CD2');
    expect(canonicalSegmentSuffix('ABC-123 CD3.mp4')).toBe('-CD3');
    expect(canonicalSegmentSuffix('ABC-123.mp4')).toBe('');
  });
});

describe('pickRelatedFiles', () => {
  const dir = 'D:/src';
  const vids = [path.join(dir, 'ABC-123.mp4'), path.join(dir, 'ABC-123-CD2.mp4')];
  const dirFiles = [
    'ABC-123.mp4', 'ABC-123-CD2.mp4',
    'ABC-123.srt', 'ABC-123.zh.srt', 'ABC-123-CD2.chs.ass',
    'ABC-123.nfo',
    'other.srt', 'OTHER.nfo',      // 非本片基名 → 不挑
    'cover.jpg',                    // 非字幕/nfo → 不挑
  ];
  it('字幕按基名前缀挑选（段级+影片级候选），nfo 精确同基名', () => {
    const r = pickRelatedFiles(dirFiles, vids, { includeSubtitles: true, includeNfo: true });
    expect(r.subtitles.map(x => path.basename(x.path)).sort())
      .toEqual(['ABC-123-CD2.chs.ass', 'ABC-123.srt', 'ABC-123.zh.srt']);
    expect(r.nfos.map(x => path.basename(x.path))).toEqual(['ABC-123.nfo']);
  });
  it('开关关闭时不挑', () => {
    const r = pickRelatedFiles(dirFiles, vids, { includeSubtitles: false, includeNfo: false });
    expect(r.subtitles).toEqual([]);
    expect(r.nfos).toEqual([]);
  });
  it('分段片按影片基名命名的字幕也能挑到（常态：DEF-456.zh.srt ↔ DEF-456-cd1.mp4）', () => {
    const segVids = [path.join(dir, 'DEF-456-cd1.mp4'), path.join(dir, 'DEF-456-cd2.mp4')];
    const r = pickRelatedFiles(['DEF-456-cd1.mp4', 'DEF-456-cd2.mp4', 'DEF-456.zh.srt', 'DEF-456.nfo'], segVids, {
      includeSubtitles: true, includeNfo: true,
    });
    expect(r.subtitles.map(x => path.basename(x.path))).toEqual(['DEF-456.zh.srt']);
    expect(r.subtitles[0].matchedBase).toBe('def-456');
    expect(r.nfos.map(x => path.basename(x.path))).toEqual(['DEF-456.nfo']);
  });
});

describe('videoTargetPath / sidecarTargetPath', () => {
  it('分段保留各自 -CD 后缀，扩展名不变', () => {
    expect(videoTargetPath('D:/src/ABC-123-cd2.mp4', 'D:/Archive/ABC-123', 'ABC-123'))
      .toBe(path.join('D:/Archive/ABC-123', 'ABC-123-CD2.mp4'));
    expect(videoTargetPath('D:/src/ABC-123.wmv', 'D:/Archive/ABC-123', 'ABC-123'))
      .toBe(path.join('D:/Archive/ABC-123', 'ABC-123.wmv'));
  });
  it('字幕保留 .zh/.ja 变体尾巴（基名+尾巴重拼）', () => {
    expect(sidecarTargetPath('D:/src/ABC-123.zh.srt', 'D:/A', 'NEW-1', 'abc-123'))
      .toBe(path.join('D:/A', 'NEW-1.zh.srt'));
    expect(sidecarTargetPath('D:/src/ABC-123.srt', 'D:/A', 'NEW-1', 'abc-123'))
      .toBe(path.join('D:/A', 'NEW-1.srt'));
  });
  it('matchedBase 不匹配时兜底用自身扩展名', () => {
    expect(sidecarTargetPath('D:/src/DEF-456.zh.srt', 'D:/A', 'DEF-456', 'def-456'))
      .toBe(path.join('D:/A', 'DEF-456.zh.srt'));
    expect(sidecarTargetPath('D:/src/DEF-456.zh.srt', 'D:/A', 'DEF-456', ''))
      .toBe(path.join('D:/A', 'DEF-456.srt'));
  });
});

describe('resolveConflicts', () => {
  it('目标已存在加 _1；不与批次内后续目标互撞', () => {
    const exists = new Set(['d:/archive/a.mp4']);
    const { files, conflicts } = resolveConflicts([
      { from: 'D:/src/1.mp4', to: 'D:/archive/a.mp4', kind: 'video', primary: true },
      { from: 'D:/src/2.mp4', to: 'D:/archive/a.mp4', kind: 'video' },
    ], p => exists.has(p.toLowerCase()));
    expect(files[0].to).toBe('D:/archive/a_1.mp4');
    expect(files[1].to).toBe('D:/archive/a_2.mp4');
    expect(conflicts).toEqual(['D:/archive/a.mp4', 'D:/archive/a.mp4']);
  });
  it('图片目录冲突只警告不改名', () => {
    const exists = new Set(['d:/archive/x/fanart']);
    const { files, conflicts } = resolveConflicts([
      { from: 'D:/src/x/fanart', to: 'D:/archive/x/fanart', kind: 'imagedir' },
    ], p => exists.has(p.toLowerCase()));
    expect(files[0].to).toBe('D:/archive/x/fanart');
    expect(conflicts).toEqual(['D:/archive/x/fanart']);
  });
});

describe('isCrossDrive', () => {
  it('盘符不同为跨盘，大小写不敏感', () => {
    expect(isCrossDrive('D:/a/x.mp4', 'E:/b/x.mp4')).toBe(true);
    expect(isCrossDrive('d:/a/x.mp4', 'D:/b/x.mp4')).toBe(false);
  });
});

describe('buildFilmMoves', () => {
  const mkInput = (over: Partial<Parameters<typeof buildFilmMoves>[0]> = {}) => ({
    options: opts(),
    baseName: 'ABC-123',
    dirTemplate: '{VID}',
    vars: { Actor: '苍井空' },
    vid: 'ABC-123',
    primaryPath: 'D:/src/ABC-123.mp4',
    videoPaths: ['D:/src/ABC-123.mp4'],
    dirFiles: ['ABC-123.mp4'],
    ...over,
  });
  it('每片一夹（{VID}）：视频/字幕/nfo/图片目录齐全', () => {
    const r = buildFilmMoves(mkInput({
      dirFiles: ['ABC-123.mp4', 'ABC-123.srt', 'ABC-123.nfo', 'fanart', 'poster'],
    }));
    expect(r.filmDir).toBe(path.join('D:/Archive', 'ABC-123'));
    const kinds = r.files.map(f => f.kind).sort();
    expect(kinds).toEqual(['imagedir', 'imagedir', 'nfo', 'subtitle', 'video']);
    expect(r.files.find(f => f.primary)?.to).toBe(path.join(r.filmDir, 'ABC-123.mp4'));
    expect(r.files.find(f => f.kind === 'imagedir')?.to).toBe(path.join(r.filmDir, 'fanart'));
  });
  it('按女优方案：目标 = 女优/番号/', () => {
    const r = buildFilmMoves(mkInput({ dirTemplate: '{Actor}/{VID}' }));
    expect(r.filmDir).toBe(path.join('D:/Archive', '苍井空', 'ABC-123'));
  });
  it('平铺（空模板）：目标 = targetDir 本身', () => {
    const r = buildFilmMoves(mkInput({ dirTemplate: '' }));
    expect(r.filmDir).toBe('D:/Archive');
  });
});

describe('renderArchiveDir（归档方案结构模板）', () => {
  const vars = { Actor: '苍井空', Genre: '中文字幕', Year: 2024, Title: 'Test' };
  it('按女优 / 按类型 / 按年份多段路径', () => {
    expect(renderArchiveDir('{Actor}/{VID}', vars, 'ABC-123')).toBe(path.join('苍井空', 'ABC-123').replace(/\\/g, '/'));
    expect(renderArchiveDir('{Genre}/{VID}', vars, 'ABC-123')).toBe(path.join('中文字幕', 'ABC-123').replace(/\\/g, '/'));
    expect(renderArchiveDir('{Year}/{VID}', vars, 'ABC-123')).toBe(path.join('2024', 'ABC-123').replace(/\\/g, '/'));
  });
  it('空变量段兜底「未分类」', () => {
    expect(renderArchiveDir('{Actor}/{VID}', { Actor: '' }, 'ABC-123').replace(/\\/g, '/'))
      .toBe(path.join('未分类', 'ABC-123').replace(/\\/g, '/'));
    expect(renderArchiveDir('{Genre}/{Actor}/{VID}', {}, 'ABC-123').replace(/\\/g, '/'))
      .toBe(path.join('未分类', '未分类', 'ABC-123').replace(/\\/g, '/'));
  });
  it('{FirstLetter}：字母原样、数字归 #', () => {
    expect(renderArchiveDir('{FirstLetter}/{VID}', vars, 'ABC-123').replace(/\\/g, '/'))
      .toBe(path.join('A', 'ABC-123').replace(/\\/g, '/'));
    expect(renderArchiveDir('{FirstLetter}/{VID}', vars, '259HUB-001').replace(/\\/g, '/'))
      .toBe(path.join('#', '259HUB-001').replace(/\\/g, '/'));
    expect(renderArchiveDir('{FirstLetter}/{VID}', vars, '').replace(/\\/g, '/'))
      .toBe(path.join('#', '未分类').replace(/\\/g, '/'));
  });
  it('按系列：{Series} 变量渲染', () => {
    expect(renderArchiveDir('{Series}/{VID}', { Series: 'DEF出品系列' }, 'ABC-123').replace(/\\/g, '/'))
      .toBe(path.join('DEF出品系列', 'ABC-123').replace(/\\/g, '/'));
    expect(renderArchiveDir('{Series}/{VID}', {}, 'ABC-123').replace(/\\/g, '/'))
      .toBe(path.join('未分类', 'ABC-123').replace(/\\/g, '/'));
  });
  it('段内非法字符被清理；空模板 = 平铺', () => {
    expect(renderArchiveDir('{Actor}', { Actor: 'A/B:C' }, 'X-1')).toBe('A_B_C');
    expect(renderArchiveDir('', vars, 'ABC-123')).toBe('');
  });
  it('预设表：六大方案模板就位', () => {
    const keys = ARCHIVE_PRESETS.map(p => p.key);
    expect(keys).toEqual(['actor', 'series', 'genre', 'year', 'letter', 'film', 'flat']);
  });
});
