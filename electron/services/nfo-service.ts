/* ============================================================
   NfoService - NFO 导入/导出（骨架）
   对应 03-核心业务功能.md §B9
   ============================================================ */
import * as fs from 'fs';
import * as path from 'path';

export interface NfoParsedData {
  title?: string;
  originaltitle?: string;
  sorttitle?: string;
  set?: string;
  studio?: string;
  maker?: string;
  publisher?: string;
  year?: number;
  release?: string;
  premiered?: string;
  tagline?: string;
  outline?: string;
  plot?: string;
  runtime?: number;
  director?: string;
  actors?: { name: string; role?: string; thumb?: string }[];
  genre?: string[];
  tag?: string[];
  label?: string[];
  num?: string;         // VID / Code
  rating?: number;
  customrating?: string;
  webtype?: string;     // jav / fc2 / bus / db / library
  poster?: string;
  thumb?: string;
  fanart?: string;
}

/** 从文件路径加载并解析 NFO（Jvedio 标准 XML） */
export function parseNfoFile(filePath: string): NfoParsedData | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const xml = fs.readFileSync(filePath, 'utf-8');
    return parseNfoXml(xml);
  } catch {
    return null;
  }
}

/** 极简 XML 解析：逐节点提取（不引入 xmldom，保持零依赖） */
export function parseNfoXml(xml: string): NfoParsedData {
  const result: NfoParsedData = {};
  function grab(tag: string): string | undefined {
    const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i');
    const m = xml.match(re);
    return m ? m[1].trim() : undefined;
  }
  result.title = grab('title');
  result.originaltitle = grab('originaltitle');
  result.sorttitle = grab('sorttitle');
  result.set = grab('set');
  result.studio = grab('studio') || grab('maker') || grab('publisher');
  result.maker = grab('maker');
  result.publisher = grab('publisher');
  result.year = (grab('year') !== undefined) ? parseInt(grab('year')!, 10) : undefined;
  result.release = grab('release') || grab('premiered');
  result.premiered = grab('premiered');
  result.runtime = (grab('runtime') !== undefined) ? parseInt(grab('runtime')!, 10) : undefined;
  result.tagline = grab('tagline');
  result.outline = grab('outline');
  result.plot = grab('plot');
  result.director = grab('director');
  result.num = grab('num') || grab('id');
  result.rating = (grab('rating') !== undefined) ? parseFloat(grab('rating')!) : undefined;
  result.customrating = grab('customrating');
  result.webtype = grab('webtype');
  result.poster = grab('poster');
  result.thumb = grab('thumb');
  result.fanart = grab('fanart');
  // genre / tag
  result.genre = extractMulti(xml, 'genre');
  result.tag = extractMulti(xml, 'tag');
  result.label = extractMulti(xml, 'label');
  // actors
  result.actors = extractActors(xml);
  return result;
}

function extractMulti(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1].trim());
  return out;
}

function extractActors(xml: string): NfoParsedData['actors'] {
  const out: NonNullable<NfoParsedData['actors']> = [];
  const re = /<actor>([\s\S]*?)<\/actor>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const name = block.match(/<name>([\s\S]*?)<\/name>/)?.[1]?.trim();
    if (!name) continue;
    out.push({
      name,
      role: block.match(/<role>([\s\S]*?)<\/role>/)?.[1]?.trim(),
      thumb: block.match(/<thumb>([\s\S]*?)<\/thumb>/)?.[1]?.trim(),
    });
  }
  return out;
}

/** 导出 NFO 到指定路径（骨架，后续补充完整字段） */
export function saveNfo(filePath: string, data: Partial<NfoParsedData>): boolean {
  try {
    const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>', '<movie>'];
    const simple = ['title', 'originaltitle', 'sorttitle', 'set', 'studio', 'maker', 'publisher',
      'release', 'premiered', 'tagline', 'outline', 'plot', 'director', 'num', 'customrating',
      'webtype', 'poster', 'thumb', 'fanart'] as const;
    for (const k of simple) {
      if ((data as any)[k]) lines.push(`  <${k}>${escapeXml(String((data as any)[k]))}</${k}>`);
    }
    if (data.year) lines.push(`  <year>${data.year}</year>`);
    if (data.runtime) lines.push(`  <runtime>${data.runtime}</runtime>`);
    if (data.rating) lines.push(`  <rating>${data.rating}</rating>`);
    (data.genre || []).forEach(g => lines.push(`  <genre>${escapeXml(g)}</genre>`));
    (data.tag || []).forEach(g => lines.push(`  <tag>${escapeXml(g)}</tag>`));
    (data.label || []).forEach(g => lines.push(`  <label>${escapeXml(g)}</label>`));
    (data.actors || []).forEach(a => {
      lines.push('  <actor>');
      lines.push(`    <name>${escapeXml(a.name)}</name>`);
      if (a.role) lines.push(`    <role>${escapeXml(a.role)}</role>`);
      if (a.thumb) lines.push(`    <thumb>${escapeXml(a.thumb)}</thumb>`);
      lines.push('  </actor>');
    });
    lines.push('</movie>');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, lines.join('\n'), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** Jvedio 特有 WebType 映射：原始源映射为内部短标识（§B9） */
export function mapJvedioWebType(source: string): string {
  return (source || '').replace(/jav/gi, '').replace(/fc2adult/gi, 'fc2').toLowerCase() || 'jav';
}
