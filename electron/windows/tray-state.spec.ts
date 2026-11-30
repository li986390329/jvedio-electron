// tray-state.spec.ts —— 托盘纯状态逻辑单测（tray.ts 的文案/判定全部从这里出）
import { describe, it, expect } from 'vitest';
import {
  buildAllFinishedNotice, buildDriveNotice, buildExitConfirm, buildTaskPanelLabel,
  buildTrayTooltip, isTrayBusy, playbackTitle,
} from './tray-state';

describe('buildTrayTooltip', () => {
  it('播放中优先于任务数', () => {
    expect(buildTrayTooltip({ running: 3, completed: 0, failed: 0 }, { title: 'ABC-123.mp4' }))
      .toBe('Jvedio — 正在播放：ABC-123.mp4');
  });
  it('未播放但有任务运行中 → 运行中计数', () => {
    expect(buildTrayTooltip({ running: 2, completed: 0, failed: 0 }, null))
      .toBe('Jvedio — 2 个任务运行中');
  });
  it('空闲 → 仅应用名', () => {
    expect(buildTrayTooltip({ running: 0, completed: 5, failed: 1 }, null)).toBe('Jvedio');
  });
  it('播放标题为空时回退任务数', () => {
    expect(buildTrayTooltip({ running: 1, completed: 0, failed: 0 }, { title: '' }))
      .toBe('Jvedio — 1 个任务运行中');
  });
});

describe('isTrayBusy', () => {
  it('运行中 > 0 为 busy', () => {
    expect(isTrayBusy(1)).toBe(true);
    expect(isTrayBusy(9)).toBe(true);
  });
  it('无任务运行不 busy', () => {
    expect(isTrayBusy(0)).toBe(false);
  });
});

describe('buildTaskPanelLabel', () => {
  it('空闲时不带计数', () => {
    expect(buildTaskPanelLabel(0)).toBe('任务面板');
  });
  it('运行中带计数', () => {
    expect(buildTaskPanelLabel(4)).toBe('任务面板（运行中 4）');
  });
});

describe('playbackTitle', () => {
  it('本地 Windows 路径取文件名', () => {
    expect(playbackTitle('D:\\Media\\ABC-123.mp4')).toBe('ABC-123.mp4');
  });
  it('本地 POSIX 路径取文件名', () => {
    expect(playbackTitle('/media/videos/ABC-123.mp4')).toBe('ABC-123.mp4');
  });
  it('HLS URL 取末段并去 query', () => {
    expect(playbackTitle('https://cdn.example.com/hls/ABC-123/source1280.m3u8?token=x&Expires=1'))
      .toBe('source1280.m3u8');
  });
  it('URL 中的转义字符解码', () => {
    expect(playbackTitle('https://cdn.example.com/a%20b.mp4')).toBe('a b.mp4');
  });
  it('空串安全', () => {
    expect(playbackTitle('')).toBe('');
  });
});

describe('buildExitConfirm', () => {
  it('文案带运行中数量', () => {
    const c = buildExitConfirm(3);
    expect(c.message).toContain('3');
    expect(c.detail).toContain('下次启动');
  });
});

describe('buildAllFinishedNotice', () => {
  it('只成功', () => {
    expect(buildAllFinishedNotice(2, 0).body).toBe('全部任务已完成（成功 2）');
  });
  it('有失败', () => {
    expect(buildAllFinishedNotice(2, 1).body).toBe('全部任务已完成（成功 2 / 失败 1）');
  });
  it('零计数无括号', () => {
    expect(buildAllFinishedNotice(0, 0).body).toBe('全部任务已完成');
  });
});

describe('buildDriveNotice', () => {
  it('上线文案', () => {
    const n = buildDriveNotice(true, 'E:\\', 12);
    expect(n.body).toContain('E:\\');
    expect(n.body).toContain('12');
    expect(n.body).toContain('恢复');
  });
  it('离线文案', () => {
    const n = buildDriveNotice(false, 'E:\\', 7);
    expect(n.body).toContain('移除');
    expect(n.body).toContain('隐藏');
  });
});
