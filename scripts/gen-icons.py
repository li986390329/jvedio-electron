#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Jvedio 品牌图标生成器
================================================================
设计语言：圆角渐变方块（品牌容器）+ 白色几何符号「J ▶」——
品牌首字母 J（粗圆笔画、底部钩弧）与播放三角并置，点明「视频媒体库」。

单一数据源：本文件既是 PNG/ICO/ICNS 的绘制脚本，也是 logo.svg 的来源，
几何常量只写一份，保证矢量版与位图版完全一致（不会出现两套走样）。

产物：
  resources/icon.ico      Windows 安装包 / exe 图标（多尺寸）
  resources/icon.png      512（Linux AppImage/deb）
  resources/icon.icns     macOS
  public/favicon.ico      窗口标题栏图标（Electron BrowserWindow）
  public/favicon.svg      网页 favicon
  public/logo.svg         应用内矢量 logo
  public/icon.png         应用内位图 logo（512）
  public/tray-icon.png    系统托盘（64）

用法：
  python scripts/gen-icons.py [--preview]      # --preview 只出预览图，不写产物
"""

import math
import os
import struct
import sys

from PIL import Image, ImageDraw

# ---------------------------------------------------------------- 几何常量
# 坐标系：viewBox 0 0 1024 1024，y 轴向下（与 SVG 一致）
W = 1024

# 背景圆角方块
BG_RADIUS = 226          # 圆角半径（约边长 22%，接近现代 squircle 观感）
C0 = (47, 92, 255)       # 渐变起点（左上）：品牌蓝 #2F5CFF
C1 = (24, 205, 235)      # 渐变终点（右下）：亮青   #18CDEB

# 白色前景
FG = (255, 255, 255, 255)
SW = 125.0               # 笔画宽度（stroke-width）
R_CAP = SW / 2.0

# —— 符号一：字母 J ——
J_TOP = 255.0            # 竖干顶端（圆帽圆心）
J_BOT = 585.0            # 竖干底端 = 钩弧起点
ARC_C = (345.0, 585.0)   # 钩弧圆心（与竖干底端同高）
ARC_R = 132.0
# 竖干中心线必须过钩弧 θ=0 端面的中点（ARC_C.x + ARC_R），
# 否则竖干与弧环衔接处会突出一个小楔形台阶。
J_CX = ARC_C[0] + ARC_R  # = 477.0
ARC_A0 = 0.0             # 0° = 竖干底端，角度增加沿屏幕顺时针
ARC_A1 = 200.0           # 200° = 钩尾上翘
ARC_STEP = 2.0           # 弧环轮廓采样步长

# —— 符号二：播放三角 ——
P_X = 628.0              # 左竖边 x
P_Y0, P_Y1 = 331.0, 641.0
P_TIP = (836.0, 486.0)

# 整体居中偏移：由包围盒反推（见 bbox 计算），让图形在方块里视觉居中
OFF_X = 19.0
OFF_Y = 26.0

# ---------------------------------------------------------------- 路径计算


def _pt(cx, cy, r, deg):
    rad = math.radians(deg)
    return (cx + r * math.cos(rad), cy + r * math.sin(rad))


def stem_points():
    """J 的中心线（竖干 + 钩弧），已应用整体偏移。"""
    pts = [(J_CX, J_TOP), (J_CX, J_BOT)]
    a = ARC_A0
    while a < ARC_A1:
        pts.append(_pt(ARC_C[0], ARC_C[1], ARC_R, a))
        a += ARC_STEP
    pts.append(_pt(ARC_C[0], ARC_C[1], ARC_R, ARC_A1))
    return [(x + OFF_X, y + OFF_Y) for x, y in pts]


def arc_ring_points():
    """钩弧的环形轮廓（外弧正走 + 内弧回走），用于无毛刺的 polygon 填充。"""
    ro, ri = ARC_R + R_CAP, ARC_R - R_CAP
    ring = []
    a = ARC_A0
    while a < ARC_A1:
        ring.append(_pt(ARC_C[0], ARC_C[1], ro, a))
        a += ARC_STEP
    ring.append(_pt(ARC_C[0], ARC_C[1], ro, ARC_A1))
    a = ARC_A1
    while a > ARC_A0:
        ring.append(_pt(ARC_C[0], ARC_C[1], ri, a))
        a -= ARC_STEP
    ring.append(_pt(ARC_C[0], ARC_C[1], ri, ARC_A0))
    return [(x + OFF_X, y + OFF_Y) for x, y in ring]


def tri_points():
    """播放三角（应用偏移）。"""
    return [(P_X + OFF_X, P_Y0 + OFF_Y), (P_X + OFF_X, P_Y1 + OFF_Y),
            (P_TIP[0] + OFF_X, P_TIP[1] + OFF_Y)]


def arc_end():
    """钩尾端点（圆帽圆心）。"""
    x, y = _pt(ARC_C[0], ARC_C[1], ARC_R, ARC_A1)
    return (x + OFF_X, y + OFF_Y)


def j_top():
    return (J_CX + OFF_X, J_TOP + OFF_Y)


# ---------------------------------------------------------------- 位图绘制


def make_gradient(size):
    """135° 线性渐变：2x2 双角插值后放大，等价于精确的线性渐变。"""
    g = Image.new("RGB", (2, 2))
    mid = tuple((a + b) // 2 for a, b in zip(C0, C1))
    px = g.load()
    px[0, 0] = C0
    px[1, 0] = mid
    px[0, 1] = mid
    px[1, 1] = C1
    return g.resize((size, size), Image.BILINEAR)


def draw_logo(size, ss=3):
    """绘制正方形 logo：ss 倍超采样后 LANCZOS 缩小（抗锯齿）。

    前景全部用 polygon / ellipse 硬边填充 —— 不用 ImageDraw.line 的
    joint（大宽度 + 密集采样点会出放射状毛刺）。
    """
    s = size * ss
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))

    # 圆角方块背景
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, s - 1, s - 1], radius=int(BG_RADIUS / W * s), fill=255
    )
    img.paste(make_gradient(s), (0, 0), mask)

    d = ImageDraw.Draw(img)
    k = s / W  # 1024 → 超采样画布缩放系数
    r = R_CAP * k

    def poly(pts):
        d.polygon([(x * k, y * k) for x, y in pts], fill=FG)

    def dot(p):
        d.ellipse([p[0] * k - r, p[1] * k - r, p[0] * k + r, p[1] * k + r], fill=FG)

    # —— J ——
    cx = (J_CX + OFF_X) * k
    # 竖干：矩形 + 顶部圆帽（= SVG stroke-linecap round）
    d.rectangle([cx - r, J_TOP * k, cx + r, (J_BOT + 1) * k], fill=FG)
    dot(j_top())
    # 钩弧：环形轮廓 + 末端圆帽
    poly(arc_ring_points())
    dot(arc_end())

    # —— 播放三角 ——
    poly(tri_points())

    return img.resize((size, size), Image.LANCZOS)


# ---------------------------------------------------------------- 矢量输出


def svg_text():
    """与位图共用同一套几何常量的 SVG。"""
    def fmt(v):
        s = f"{v:g}"
        return s

    tx, ty = j_top()
    bx = J_CX + OFF_X
    by = J_BOT + OFF_Y
    ex, ey = arc_end()
    tri = " ".join(f"{fmt(x)},{fmt(y)}" for x, y in tri_points())
    c0 = "#%02X%02X%02X" % C0
    c1 = "#%02X%02X%02X" % C1
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {W}" width="{W}" height="{W}">
  <defs>
    <linearGradient id="jv-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{c0}"/>
      <stop offset="1" stop-color="{c1}"/>
    </linearGradient>
    <clipPath id="jv-clip">
      <rect width="{W}" height="{W}" rx="{BG_RADIUS}"/>
    </clipPath>
  </defs>
  <g clip-path="url(#jv-clip)">
    <rect width="{W}" height="{W}" fill="url(#jv-bg)"/>
  </g>
  <g fill="#fff" stroke="none">
    <polygon points="{tri}"/>
    <path d="M {fmt(tx)} {fmt(ty)} L {fmt(bx)} {fmt(by)} "
          fill="none" stroke="#fff" stroke-width="{fmt(SW)}" stroke-linecap="round"/>
    <path d="M {fmt(bx)} {fmt(by)} A {fmt(ARC_R)} {fmt(ARC_R)} 0 1 1 {fmt(ex)} {fmt(ey)}"
          fill="none" stroke="#fff" stroke-width="{fmt(SW)}" stroke-linecap="round"/>
  </g>
</svg>
'''


# ---------------------------------------------------------------- ICNS 封装


def write_icns(path, sizes):
    """手写 ICNS 容器：头部 + 若干 PNG 条目（比依赖 Pillow 的 icns 保存更稳）。"""
    TAG = {16: b"icp4", 32: b"ic11", 64: b"ic12", 128: b"ic07",
           256: b"ic08", 512: b"ic09", 1024: b"ic10"}
    import io

    entries = b""
    for sz in sizes:
        if sz not in TAG:
            continue
        buf = io.BytesIO()
        draw_logo(sz).save(buf, format="PNG")
        data = buf.getvalue()
        entries += TAG[sz] + struct.pack(">I", len(data) + 8) + data
    with open(path, "wb") as f:
        f.write(b"icns" + struct.pack(">I", len(entries) + 8) + entries)


# ---------------------------------------------------------------- 主流程


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    preview_only = "--preview" in sys.argv

    if preview_only:
        out = os.path.join(root, ".icon-preview.png")
        Image.alpha_composite(
            Image.new("RGBA", (512, 512), (255, 255, 255, 255)), draw_logo(512)
        ).convert("RGB").save(out)
        # 小尺寸可读性检查条：16/24/32/48/64 并排
        strip = Image.new("RGBA", (64 * 5 + 24, 96), (245, 246, 248, 255))
        x = 8
        for sz in (16, 24, 32, 48, 64):
            strip.alpha_composite(draw_logo(sz), (x, (96 - sz) // 2))
            x += 64 + 4
        strip.convert("RGB").save(os.path.join(root, ".icon-preview-sizes.png"))
        print("preview:", out)
        return

    res = os.path.join(root, "resources")
    pub = os.path.join(root, "public")
    os.makedirs(res, exist_ok=True)
    os.makedirs(pub, exist_ok=True)

    base = draw_logo(512)

    # Windows / Linux / 打包
    base.save(os.path.join(res, "icon.ico"),
              sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    base.save(os.path.join(res, "icon.png"))
    write_icns(os.path.join(res, "icon.icns"), [16, 32, 64, 128, 256, 512])

    # 渲染进程 / 窗口 / 托盘
    base.save(os.path.join(pub, "favicon.ico"),
              sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (256, 256)])
    base.save(os.path.join(pub, "icon.png"))
    draw_logo(64).save(os.path.join(pub, "tray-icon.png"))

    svg = svg_text()
    for p in (os.path.join(pub, "favicon.svg"), os.path.join(pub, "logo.svg")):
        with open(p, "w", encoding="utf-8") as f:
            f.write(svg)

    print("icons written:")
    for p in ["resources/icon.ico", "resources/icon.png", "resources/icon.icns",
              "public/favicon.ico", "public/favicon.svg", "public/logo.svg",
              "public/icon.png", "public/tray-icon.png"]:
        fp = os.path.join(root, p)
        print(f"  {p:<26} {os.path.getsize(fp)} bytes" if os.path.exists(fp) else f"  {p:<26} MISSING")


if __name__ == "__main__":
    main()
