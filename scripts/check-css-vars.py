"""扫描指定 .vue 里引用的 CSS 变量，检查它们是否在全局样式表里定义。
用不存在的 var() 会让整条声明静默失效（不报错、不回退），是这类项目最常见的
「改了却没效果」来源。局部 --accent 之类在组件内定义的算已定义。"""
import io, os, re, sys, glob

# 全局定义源
defs = set()
for p in glob.glob('src/styles/*.css'):
    s = io.open(p, encoding='utf-8').read()
    for m in re.finditer(r'(--[A-Za-z0-9_-]+)\s*:', s):
        defs.add(m.group(1))
# element-plus 主题变量
defs.add('--el-color-primary')

targets = sys.argv[1:] or ['src/components/hints/LabelBrowser.vue']
for p in targets:
    s = io.open(p, encoding='utf-8').read()
    # 组件内部定义的变量（局部变量声明 + :style 动态绑定）也算
    # :style="{ '--x': v }" 这种是运行时赋值，静态扫不到定义，必须单独识别
    local = set(re.findall(r'(--[A-Za-z0-9_-]+)\s*:', s))
    local |= set(re.findall(r"'\s*(--[A-Za-z0-9_-]+)\s*'\s*:", s))
    used = {}
    for m in re.finditer(r'var\(\s*(--[A-Za-z0-9_-]+)', s):
        used.setdefault(m.group(1), 0)
        used[m.group(1)] += 1
    missing = {k: v for k, v in used.items() if k not in defs and k not in local}
    print(f'{p}: 引用 {len(used)} 个变量, 未定义 {len(missing)} 个')
    for k, v in sorted(missing.items(), key=lambda x: -x[1]):
        print(f'   MISSING {k}  (x{v})')
    # 有兜底值的变量（var(x, fallback)）即使未定义也安全，提示即可
    for m in re.finditer(r'var\(\s*(--[A-Za-z0-9_-]+)\s*,', s):
        if m.group(1) in missing:
            print(f'   (有兜底) {m.group(1)}')
