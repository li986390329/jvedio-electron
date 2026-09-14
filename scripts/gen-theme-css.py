import os
import math

def h2r(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i+2], 16) for i in (0, 2, 4))

def r2h(c):
    # 四舍五入（half-up）；Python 内置 round() 是 banker's rounding，
    # 会比 Element Plus 的取值差 1（如 #3375b9 会被算成 #3375B8）。
    return '#%02X%02X%02X' % tuple(max(0, min(255, int(math.floor(x + 0.5)))) for x in c)

def mix(a, b, w):
    return tuple(x * (1 - w) + y * w for x, y in zip(a, b))

W = (255, 255, 255)
K = (0, 0, 0)
D = (0x14, 0x14, 0x14)  # Element Plus dark mix base

# key, hex, Chinese label
ACCENTS = [
    ('blue',   '#409EFF', '经典蓝'),
    ('green',  '#22A06B', '青翠绿'),
    ('purple', '#9B5DE5', '优雅紫'),
    ('orange', '#E07C4A', '活力橙'),
    ('cyan',   '#00A3C4', '碧海青'),
    ('rose',   '#E8547C', '玫瑰粉'),
]
TONES = [('success', '#67C23A'), ('warning', '#E6A23C'), ('danger', '#F56C6C'), ('info', '#909399')]


def pal_light(h):
    b = h2r(h)
    return {
        'base': h.upper(),
        'l3': r2h(mix(b, W, .3)), 'l5': r2h(mix(b, W, .5)), 'l7': r2h(mix(b, W, .7)),
        'l8': r2h(mix(b, W, .8)), 'l9': r2h(mix(b, W, .9)), 'd2': r2h(mix(b, K, .2)),
    }


def pal_dark(h):
    b = h2r(h)
    return {
        'base': h.upper(),
        'l3': r2h(mix(b, D, .3)), 'l5': r2h(mix(b, D, .5)), 'l7': r2h(mix(b, D, .7)),
        'l8': r2h(mix(b, D, .8)), 'l9': r2h(mix(b, D, .9)), 'd2': r2h(mix(b, W, .2)),
    }


def chip_light(h):
    """浅色：底色比 EP light-8 更实一点，文字用 dark-2 加深，并给一条可见描边。"""
    b = h2r(h)
    return {'bg': r2h(mix(b, W, .82)), 'fg': r2h(mix(b, K, .25)), 'bd': r2h(mix(b, W, .45))}


def chip_dark(h):
    """深色：沿用现有观感（EP dark light-8 底 + 原色文字），不加描边。"""
    b = h2r(h)
    return {'bg': r2h(mix(b, D, .8)), 'fg': h.upper(), 'bd': 'transparent'}


# 深色「选中态」底色：蓝色为现有手工配色，必须逐字保留；其余主题色取同权重深色调
DARK_ACTIVE_BG = {
    'blue': '#2B5278', 'green': '#235440', 'purple': '#4A3170',
    'orange': '#7A4526', 'cyan': '#14525F', 'rose': '#752B44',
}


def emit_pal(sel, p, key='blue', dark=False):
    """输出一套主题色的 EP 色阶 + 侧栏/标签栏选中态配色"""
    lines = [
        f'{sel} {{',
        f"  --el-color-primary: {p['base']};",
        f"  --el-color-primary-light-3: {p['l3']};",
        f"  --el-color-primary-light-5: {p['l5']};",
        f"  --el-color-primary-light-7: {p['l7']};",
        f"  --el-color-primary-light-8: {p['l8']};",
        f"  --el-color-primary-light-9: {p['l9']};",
        f"  --el-color-primary-dark-2: {p['d2']};",
        f"  --accent-color: {p['base']};",
    ]
    if dark:
        # 深色：选中底用手挑的深色调，选中文字用「原色提亮 30%」(蓝色即现有 #79BBFF)
        lines.append(f"  --sidebar-active-bg: {DARK_ACTIVE_BG[key]};")
        lines.append(f"  --sidebar-active-fg: {r2h(mix(h2r(p['base']), W, .3))};")
        lines.append(f"  --tabbar-active-bg: {DARK_ACTIVE_BG[key]};")
    else:
        # 浅色：选中底 = light-9、选中字 = 原色（蓝色即现有 #ECF5FF / #409EFF）
        lines.append(f"  --sidebar-active-bg: {p['l9']};")
        lines.append(f"  --sidebar-active-fg: {p['base']};")
        lines.append(f"  --tabbar-active-bg: {p['l9']};")
    lines.append('}')
    return '\n'.join(lines)


def emit_chip(sel, c):
    return f"""{sel} {{
  --chip-primary-bg: {c['bg']};
  --chip-primary-fg: {c['fg']};
  --chip-primary-border: {c['bd']};
}}"""


out = []
out.append("""/* ============================================================
   主题色系统 theme.css（自动生成，勿手改；改配色请重新生成）
   ------------------------------------------------------------
   1) 多主题色：html[data-accent="blue|green|purple|orange|cyan|rose"]
      每套主题色同时给出「浅色」与「深色」两套 EP 色阶，
      算法与 Element Plus 官方一致：
        浅色 light-N = mix(原色, 白, N/10)，dark-2 = mix(原色, 黑, .2)
        深色 light-N = mix(原色, #141414, N/10)，dark-2 = mix(原色, 白, .2)
      → 默认 blue + dark 的取值与改造前逐字相同，深色观感零变化。
   2) 标签对比度：--chip-<tone>-{bg,fg,border}
      浅色模式此前直接用 light-8/9（近白）当标签底色，压在白卡片上几乎看不见；
      现改为「加深文字(dark-2→更暗) + 实一点的底 + 明确描边」，白底上可辨。
      深色模式沿用原观感（近黑底 + 原色字），不加描边，保持现有深色不变。
   ============================================================ */

/* ========== 浅色：默认主题色（blue），无 data-accent 时兜底 ========== */""")

blue = '#409EFF'
out.append(emit_pal(':root', pal_light(blue), 'blue', False))
out.append('')
out.append(emit_chip(':root', chip_light(blue)))

out.append("""
/* ========== 浅色：各主题色 ========== */""")
for key, hx, label in ACCENTS:
    out.append(f"/* {label} */")
    out.append(emit_pal(f'html[data-accent="{key}"]', pal_light(hx), key, False))
    out.append(emit_chip(f'html[data-accent="{key}"]', chip_light(hx)))
    out.append('')

out.append("""/* ========== 深色：默认主题色（blue），无 data-accent 时兜底 ========== */""")
out.append(emit_pal('html.dark', pal_dark(blue), 'blue', True))
out.append('')
out.append(emit_chip('html.dark', chip_dark(blue)))

out.append("""
/* ========== 深色：各主题色 ========== */""")
for key, hx, label in ACCENTS:
    out.append(f"/* {label} */")
    out.append(emit_pal(f'html.dark[data-accent="{key}"]', pal_dark(hx), key, True))
    out.append(emit_chip(f'html.dark[data-accent="{key}"]', chip_dark(hx)))
    out.append('')

out.append("""/* ========== 功能色标签（success/warning/danger/info），不随主题色变化 ========== */""")
out.append(':root {')
for name, hx in TONES:
    c = chip_light(hx)
    out.append(f"  --chip-{name}-bg: {c['bg']};")
    out.append(f"  --chip-{name}-fg: {c['fg']};")
    out.append(f"  --chip-{name}-border: {c['bd']};")
out.append('}')
out.append('')
out.append('html.dark {')
for name, hx in TONES:
    c = chip_dark(hx)
    out.append(f"  --chip-{name}-bg: {c['bg']};")
    out.append(f"  --chip-{name}-fg: {c['fg']};")
    out.append(f"  --chip-{name}-border: {c['bd']};")
out.append('}')

out.append("""
/* ========== 中性标签（default）：浅色加描边，深色沿用原观感 ========== */
:root {
  --chip-default-bg: #f1f2f4;
  --chip-default-fg: #5a5f66;
  --chip-default-border: #d4d7dd;
}
html.dark {
  --chip-default-bg: #34343a;
  --chip-default-fg: #c9ccd1;
  --chip-default-border: transparent;
}""")

# ---- 校验：默认 blue 的深色色阶必须与 Element Plus 官方 dark/css-vars.css 逐字一致 ----
EP_DARK = {'l3': '#3375b9', 'l5': '#2a598a', 'l7': '#213d5b',
           'l8': '#1d3043', 'l9': '#18222b', 'd2': '#66b1ff'}
_pd = pal_dark('#409EFF')
_ok = True
for _k, _v in EP_DARK.items():
    _got = _pd[_k].lower()
    if _got != _v:
        _ok = False
        print('MISMATCH', _k, _got, '!=', _v)
print('dark default palette identical to Element Plus:', _ok)

# ---- 校验：默认 blue 的浅色色阶必须与 Element Plus 默认一致 ----
EP_LIGHT = {'l3': '#79bbff', 'l5': '#a0cfff', 'l7': '#c6e2ff',
            'l8': '#d9ecff', 'l9': '#ecf5ff', 'd2': '#337ecc'}
_pl = pal_light('#409EFF')
for _k, _v in EP_LIGHT.items():
    _got = _pl[_k].lower()
    if _got != _v:
        _ok = False
        print('MISMATCH light', _k, _got, '!=', _v)
print('light default palette identical to Element Plus:', _ok)

target = r'D:\JveEle\jvedio-electron\src\styles\theme.css'
with open(target, 'w', encoding='utf-8') as f:
    f.write('\n'.join(out) + '\n')
print('written', target)
print('\n'.join(out[:40]))
