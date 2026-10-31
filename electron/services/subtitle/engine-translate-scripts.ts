// engine-translate-scripts.ts：两段离线翻译用的 Python 脚本正文
//
// 【为什么单独成文件】两段加起来 330 行，全是 Python 代码字符串 ——
// 它们是「数据」，不是 TS 逻辑。混在调用它们的 TS 函数旁边时，
// 改一句 Python 要在几百行 TS 中间翻，而读这段 TS 的人其实只想看流程。
//
// ⚠️ 两段脚本都【不能】带 `#!/usr/bin/env python` shebang：
// Windows 的 py 启动器会读脚本第一行去找解释器，它会挑 PATH 里那个 `python`
// （很可能没装 argos），于是必然 ModuleNotFoundError: No module named 'argostranslate'。
// 脚本反正都是我们显式指定解释器来跑的（"py" "tr.py" ...），shebang 没有存在意义。

// ⚠️ 这串脚本【不能】带 `#!/usr/bin/env python` 这种 shebang：
// Windows 的 py 启动器会读脚本第一行去找解释器，它会挑 PATH 里那个 `python`
// （很可能没装 argos），于是必然报 ModuleNotFoundError: No module named 'argostranslate'。
// 实测把第一行 shebang 留着 = 必失败；删掉 = 正常。
// 脚本反正都是我们显式指定解释器来跑的（"py" "tr.py" ...），shebang 没有存在意义。
export const TRANSLATE_SCRIPT = `# -*- coding: utf-8 -*-
"""
离线日 -> 中 翻译包装（argos-translate）

由 Jvedio 字幕引擎自动生成，调用方式：
    python tr.py --in <待译文本> --out <译文输出>

约定：
  * 待译文本按行写入 --in 指定的文件
  * 译文按行写回 --out 指定的文件（行数与输入一致）
  * 某一行翻译失败时原样保留该行，保证字幕不缺行
"""
import os
import argparse
import sys

LANG_FROM = "ja"
LANG_TO = "zh"
# argos 官方语言包里没有 translate-ja_zh 这种直连方向，argospm 会直接报
# Package not found。日文到中文必须经英文中转，所以要装的是这两条：
MID = "en"
# 一批送多少条去做推理。ctranslate2 的 translate_batch 会把这一批再按 token
# 数切开动态组批，所以给大一点不吃亏：32 太小，GPU 常常喂不饱。
BATCH = 128
# 设备策略：auto=能用显卡就用显卡；cuda=强制显卡（失败即报错）；cpu=锁 CPU。
# 注意 argostranslate 的 settings.device 默认是 cpu，必须显式覆盖才有的机会用显卡。
DEVICE_POLICY = "{DEVICE_POLICY}"
# 单条文本最多送多少个 token，超长直接截断，否则一条长句能拖垮整批
MAX_TOKENS = 256

INSTALL_HINT = (
    "离线翻译跑不起来：argos 的语言包没装全。请依次执行：\\n"
    "    pip install argostranslate\\n"
    "    argospm install translate-{f}-{m}\\n"
    "    argospm install translate-{m}-{t}\\n"
    "注意装的是两条（ja->en、en->zh），不是 translate-ja_zh —— "
    "argos 没有这个直连包。"
)


class BatchTranslator(object):
    """绕过 argos 分句器，直接用包内自带的 ctranslate2 模型做批量推理。

    为什么不走 argostranslate 的高层 API（translate.get_translation_system）：
    argos 1.11 只提供 stanza 和 minisbd 两种分句器，前者首次运行要往
    huggingface 拉 stanfordnlp/stanza-ja 的资源，后者往 github 拉 ja.onnx。
    代理/离线环境下两条路都是 502 直接崩，而且报错埋在模型加载里，
    看上去像「翻译失败」而不是「网络不通」。
    字幕文件天然一行一句，自己切句反而比模型更准，索性连分句器都不装。
    """

    def __init__(self):
        self._cache = {}

    def _find_package(self, from_code, to_code):
        import argostranslate.package as argos_pkg

        for pkg in argos_pkg.get_installed_packages():
            if pkg.from_code == from_code and pkg.to_code == to_code:
                return pkg
        return None

    _device = None

    @classmethod
    def device(cls):
        """显卡优先，结果缓存住，免得每个模型都去问一遍驱动。"""
        if cls._device is None:
            cls._device = cls._resolve_device()
        return cls._device

    @staticmethod
    def _resolve_device():
        policy = (DEVICE_POLICY or "auto").strip().lower()
        if policy in ("cpu", "off", "false", "0"):
            return "cpu"
        try:
            import ctranslate2

            count = ctranslate2.get_cuda_device_count()
        except Exception:
            count = 0
        if policy == "cuda":
            # 强制显卡：环境有问题就直接报，别偷偷回 cpu 让人白等
            if count > 0:
                return "cuda"
            raise RuntimeError(
                "指定了 device=cuda，但没检测到可用的 CUDA 设备"
            )
        if count > 0:
            return "cuda"
        return "cpu"

    def _build(self, key, device):
        import ctranslate2

        kw = dict(device=device, inter_threads=1)
        if device == "cpu":
            # CPU 上把线程吃满：argos 默认 intra_threads=1，等于单核跑，
            # 那是「翻得慢」的一大半原因
            kw["intra_threads"] = max(1, os.cpu_count() or 4)
        try:
            return ctranslate2.Translator(key, **kw)
        except TypeError:
            # 老版本 ctranslate2 的构造参数名不同，退回默认
            return ctranslate2.Translator(key, device=device)

    def _translator_of(self, pkg):
        model = str(pkg.package_path / "model")
        device = self.device()
        if (model, device) in self._cache:
            return self._cache[(model, device)]
        translator = self._build(model, device)
        if device == "cuda":
            # 光看设备数不够：ctranslate2 的 CUDA 版要 cuBLAS 等 DLL，
            # 机器上没装 CUDA 运行库时 get_cuda_device_count() 照样返回 1，
            # 但一推理就抛 "Library cublas64_12.dll is not found"。
            # 所以拿一句极短的话真跑一次，能跑通才算数。
            try:
                translator.translate_batch(
                    [(pkg.tokenizer.encode("テスト") or [""])[:8]], beam_size=1
                )
            except Exception as exc:
                sys.stderr.write(
                    "[warn] 显卡不可用（%s: %s），自动退回 CPU\\n" % (type(exc).__name__, exc)
                )
                device = "cpu"
                translator = self._build(model, "cpu")
        self._cache[(model, device)] = translator
        return translator

    def translate(self, from_code, to_code, texts):
        """把一批文本从 from_code 翻到 to_code，返回与输入等长的结果。"""
        pkg = self._find_package(from_code, to_code)
        if pkg is None:
            raise RuntimeError(
                INSTALL_HINT.format(f=from_code, m=MID, t=to_code)
            )
        translator = self._translator_of(pkg)
        encode = pkg.tokenizer.encode
        decode = pkg.tokenizer.decode

        encoded = [(t, (encode(t) or [""])[:MAX_TOKENS]) for t in texts]
        # 同一批里长短差得越远，浪费在 padding 上的计算越多（短的要按最长那条补）。
        # 先按 token 数排序再切批，最后按原下标还原顺序。
        order = sorted(range(len(encoded)), key=lambda i: len(encoded[i][1]))
        values = [None] * len(encoded)

        for s in range(0, len(order), BATCH):
            idxs = order[s:s + BATCH]
            results = translator.translate_batch(
                [encoded[i][1] for i in idxs],
                beam_size=1,
                length_penalty=0.2,
                replace_unknowns=True,
                max_batch_size=BATCH,
                batch_type="tokens",
            )
            for k, r in zip(idxs, results):
                src = encoded[k][0]
                try:
                    toks = (r.hypotheses[0] if r.hypotheses else []) or []
                    value = decode(toks)
                    if value.startswith(" "):
                        value = value[1:]  # 分词器加的前导空格，还原时去掉
                    values[k] = value
                except Exception as exc:
                    sys.stderr.write("[skip] 该条翻译失败，保留原文: %s\\n" % exc)
                    values[k] = src
        # 没填上的坑位一律回退原文，保证行数对得上、字幕不缺行
        return [v if v is not None else src for v, src in zip(values, texts)]


def main():
    ap = argparse.ArgumentParser(description="离线日中翻译（argos-translate）")
    ap.add_argument("--in", dest="infile", required=True)
    ap.add_argument("--out", dest="outfile", required=True)
    args = ap.parse_args()

    try:
        import argostranslate  # noqa: F401
    except ImportError:
        sys.stderr.write(INSTALL_HINT.format(f=LANG_FROM, m=MID, t=LANG_TO))
        sys.stderr.write("    (本体没装，先跑第一条 pip install argostranslate)\\n")
        sys.exit(2)

    with open(args.infile, encoding="utf-8") as f:
        # 只去掉换行符的话，CRLF 的行会留下一个回车，拼回去就变成行尾脏字符
        # （部分播放器会显示成多余空格）。所以回车也要一起去掉。
        lines = [ln.rstrip("\\r\\n") for ln in f]

    # 空行不占翻译配额；保留下标对应关系，行数必须与输入一致
    out_lines = list(lines)
    jobs = [(i, ln) for i, ln in enumerate(lines) if ln.strip()]
    total = len(jobs)
    if total == 0:
        with open(args.outfile, "w", encoding="utf-8") as f:
            f.write("\\n".join(out_lines))
        return

    # 首次要把翻译模型读进内存，几十秒属正常，先打个招呼免得以为卡死
    try:
        device = BatchTranslator.device()
    except Exception as exc:
        sys.stderr.write("[jvedio-error] %s\\n" % exc)
        sys.exit(3)
    sys.stderr.write("正在加载离线翻译模型，首次可能要几十秒…\\n")
    sys.stderr.write(f"[jvedio-progress] 0/{total}\\n")
    sys.stderr.flush()

    engine = BatchTranslator()
    # 设备要等第一个模型真正建好、自检跑通才知道最终落在哪（可能从 cuda 退回 cpu）
    sys.stderr.write(f"翻译设备：{engine.device()}（{BATCH} 条一批）\\n")
    # 连续剧里同一句台词会反复出现（「あー」「そう？」…），
    # 命中缓存就直接复用，不重复推理
    cache = {}
    for start in range(0, total, BATCH):
        chunk = jobs[start:start + BATCH]
        texts = [t for _, t in chunk]
        todo = [k for k, t in enumerate(texts) if t not in cache]
        batch = [texts[k] for k in todo]
        try:
            mid = engine.translate(LANG_FROM, MID, batch)
            final = engine.translate(MID, LANG_TO, mid)
            for k, v in zip(todo, final):
                cache[texts[k]] = v if v else texts[k]
        except Exception as exc:
            sys.stderr.write("[jvedio-error] %s\\n" % exc)
            sys.exit(3)
        for k, (idx, original) in enumerate(chunk):
            out_lines[idx] = cache.get(texts[k]) or original
        done = min(start + BATCH, total)
        sys.stderr.write(f"[jvedio-progress] {done}/{total}\\n")
        sys.stderr.flush()

    with open(args.outfile, "w", encoding="utf-8") as f:
        f.write("\\n".join(out_lines))


if __name__ == "__main__":
    main()
`

/**
 * NLLB 直连日译中脚本。
 *
 * 和 argos 那条路最大的不同：它是 jpn_Jpan -> zho_Hans **一步到位**，
 * 不再经英文中转 —— 枢轴翻译（ja->en->zh）每一跳都会丢一次语义，
 * 两跳叠加后译文常常和原文对不上，这正是用户反馈的「结果和原文没关联」。
 *
 * 解码参数很关键：默认贪心解码会出现「我也很高兴我也很高兴…」的死循环，
 * 必须开 repetition_penalty 与 no_repeat_ngram_size 压住。
 */
export const NLLB_TRANSLATE_SCRIPT = `# -*- coding: utf-8 -*-
# NLLB 直连日译中：jpn_Jpan -> zho_Hans，一步到位，不经英文中转。
import argparse
import os
import sys
import time

import ctranslate2
import sentencepiece as spm

MODEL_DIR = r"{MODEL_DIR}"
SRC = "jpn_Jpan"
TGT = "zho_Hans"
BATCH = 96
MAX_TOKENS = 200
DEVICE_POLICY = "{DEVICE_POLICY}"

def build():
    policy = (DEVICE_POLICY or "auto").strip().lower()
    if policy not in ("cpu", "off", "false", "0"):
        try:
            t = ctranslate2.Translator(MODEL_DIR, device="cuda")
            # 真跑一句才算数：只问设备数会在缺运行库时误判成可用
            t.translate_batch([[SRC] + ["テスト"] + ["</s>"]], target_prefix=[[TGT]], beam_size=1)
            sys.stderr.write("NLLB 设备：cuda\\n")
            return t
        except Exception as exc:
            sys.stderr.write("[warn] 显卡不可用（%s），回退 CPU\\n" % exc)
    sys.stderr.write("NLLB 设备：cpu\\n")
    return ctranslate2.Translator(MODEL_DIR, device="cpu")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="infile", required=True)
    ap.add_argument("--out", dest="outfile", required=True)
    args = ap.parse_args()

    sp = spm.SentencePieceProcessor()
    sp.load(os.path.join(MODEL_DIR, "sentencepiece.bpe.model"))
    translator = build()

    with open(args.infile, encoding="utf-8") as f:
        lines = [ln.rstrip("\\r\\n") for ln in f]

    jobs = [(i, t) for i, t in enumerate(lines) if t.strip()]
    total = len(jobs)
    out = list(lines)
    # 连续剧里同一句会反复出现，命中缓存就不重复推理
    cache = {}
    t0 = time.time()
    done = 0
    for s in range(0, total, BATCH):
        chunk = jobs[s:s + BATCH]
        todo = [k for k, (_, t) in enumerate(chunk) if t not in cache]
        texts = [chunk[k][1] for k in todo]
        if texts:
            encoded = [[SRC] + sp.encode(x, out_type=str)[:MAX_TOKENS] + ["</s>"] for x in texts]
            results = translator.translate_batch(
                encoded,
                target_prefix=[[TGT]] * len(encoded),
                beam_size=1,
                # 不加这两个会出现「我也很高兴我也很高兴…」无限重复
                repetition_penalty=1.2,
                no_repeat_ngram_size=3,
                max_batch_size=BATCH,
                batch_type="tokens",
            )
            for k, r in zip(todo, results):
                hyp = r.hypotheses[0] if r.hypotheses else []
                if hyp and hyp[0] == TGT:
                    hyp = hyp[1:]
                value = sp.decode(hyp).strip()
                cache[chunk[k][1]] = value or chunk[k][1]
        for item in chunk:
            idx = item[0]
            original = item[1]
            out[idx] = cache.get(original) or original
        done = min(s + BATCH, total)
        sys.stderr.write("[jvedio-progress] %d/%d\\n" % (done, total))
        sys.stderr.flush()

    with open(args.outfile, "w", encoding="utf-8") as f:
        f.write("\\n".join(out))
    sys.stderr.write("完成 %d 行，用时 %.1fs\\n" % (len(out), time.time() - t0))

main()
`
