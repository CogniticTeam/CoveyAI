#!/usr/bin/env python3
"""把界面字体的原始文件制作成随应用打包的 woff2 分包和 fonts.css。

中文 IBM Plex Sans SC / TC、英文 Instrument Sans、代码 JetBrains Mono，均为 SIL OFL 1.1。
原始文件不进仓库，用 --download 从官方仓库取回并核对 SHA-256。只在换字体或升级字体时需要运行，约 6 分钟：

  uv run --with fonttools==4.69.1 --with brotli scripts/fonts/build-ui-fonts.py --download <原始文件目录>

IBM 保留了字体名 “Plex”，子集属于修改版，所以内部字体名改为 Covey Han（OFL 第 3 条）。
"""
import argparse, hashlib, json, pathlib, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / 'packages/desktop/frontend/public/fonts'
SOURCES = json.loads((pathlib.Path(__file__).parent / 'sources.json').read_text())

# 中文字体只负责汉字、假名、注音和全角标点；字母、数字和符号交给英文字体与系统字体。
def is_cjk(u):
    return (0x2E80 <= u <= 0x33FF or 0x3400 <= u <= 0x4DBF or 0x4E00 <= u <= 0x9FFF or 0xF900 <= u <= 0xFAFF
            or 0xFE30 <= u <= 0xFE4F or 0xFF00 <= u <= 0xFFEF or u >= 0x20000 or 0x2460 <= u <= 0x24FF)

PUNCTUATION = [0x2014, 0x2026]  # 中文界面里的破折号、省略号
WEIGHTS = [('Regular', 400, '400'), ('Medium', 500, '500'), ('SemiBold', 600, '600 700')]
METRICS = 'ascent-override:96%;descent-override:24%;line-gap-override:0%;'


def decoded(codec, leads):
    result = []
    for lead in leads:
        for trail in range(0x40, 0xFF):
            try:
                text = bytes([lead, trail]).decode(codec)
            except UnicodeDecodeError:
                continue
            if len(text) == 1:
                result.append(ord(text))
    return result


def slices(cmap, region):
    """按常用程度分包：常用字一个文件，生僻字按码位分组，用到才加载。"""
    remaining = {u for u in cmap if is_cjk(u)}
    gb1, gb2 = decoded('gb2312', range(0xB0, 0xD8)), decoded('gb2312', range(0xD8, 0xF8))
    big1, big2 = decoded('big5', range(0xA4, 0xC7)), decoded('big5', range(0xC9, 0xFA))
    marks = [u for u in remaining if u < 0x3400 or 0xF900 <= u <= 0xFFEF]
    half = len(big2) // 2
    groups = [marks + gb1, gb2, big1] if region == 'sc' else [marks + big1, big2[:half], big2[half:]]
    result = []
    for group in groups:
        picked = sorted(set(group) & remaining)
        remaining -= set(picked)
        result.append(picked)
    rest = sorted(remaining)
    result += [rest[i:i + 2500] for i in range(0, len(rest), 2500)]
    return [group for group in result if group]


def css_range(points):
    parts, start, previous = [], points[0], points[0]
    for u in points[1:] + [None]:
        if u is not None and u == previous + 1:
            previous = u
            continue
        parts.append(f'U+{start:X}' if start == previous else f'U+{start:X}-{previous:X}')
        start = previous = u
    return ','.join(parts)


def rename(font, family, style):
    for record in list(font['name'].names):
        if record.nameID in (1, 2, 3, 4, 6, 16, 17, 21, 22, 25):
            font['name'].removeNames(nameID=record.nameID)
    postscript = f"{family.replace(' ', '')}-{style}"
    for name_id, value in ((1, f'{family} {style}'), (2, 'Regular'), (3, postscript), (4, f'{family} {style}'), (6, postscript), (16, family), (17, style)):
        font['name'].setName(value, name_id, 3, 1, 0x409)


def write_subset(source, points, target, family, style):
    options = subset.Options(layout_features=['halt', 'kern', 'ccmp', 'locl'], name_IDs=['*'], notdef_outline=True, glyph_names=False)
    font = TTFont(source)
    for tag in ('vhea', 'vmtx', 'meta'):
        if tag in font:
            del font[tag]
    worker = subset.Subsetter(options)
    worker.populate(unicodes=points)
    worker.subset(font)
    rename(font, family, style)
    font.flavor = 'woff2'
    font.save(target)


def face(family, file, weight, extra=''):
    return f"@font-face{{font-family:'{family}';src:url('./{file}') format('woff2');font-weight:{weight};font-display:block;{METRICS}{extra}}}"


def fetch(folder, download):
    for name, entry in SOURCES.items():
        path = folder / name
        if not path.exists():
            if not download:
                sys.exit(f'缺少 {name}，加 --download 从官方仓库取回')
            path.write_bytes(urllib.request.urlopen(entry['url'], timeout=180).read())
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != entry['sha256']:
            sys.exit(f'{name} 的 SHA-256 不符：{digest}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('sources', type=pathlib.Path)
    parser.add_argument('--download', action='store_true')
    args = parser.parse_args()
    args.sources.mkdir(parents=True, exist_ok=True)
    fetch(args.sources, args.download)
    OUT.mkdir(parents=True, exist_ok=True)
    faces, jobs, keep = [], [], {'fonts.css'}

    for source, file, family, weight, extra, limits in (
        ('InstrumentSans[wdth,wght].ttf', 'latin.woff2', 'Covey Sans', '400 700', 'size-adjust:103%;', {'wdth': 100}),
        ('InstrumentSans-Italic[wdth,wght].ttf', 'latin-italic.woff2', 'Covey Sans', '400 700', 'size-adjust:103%;font-style:italic;', {'wdth': 100}),
        ('JetBrainsMono[wght].ttf', 'mono.woff2', 'Covey Mono', '400 700', '', {'wght': (400, 700)}),
        ('JetBrainsMono-Italic[wght].ttf', 'mono-italic.woff2', 'Covey Mono', '400 700', 'font-style:italic;', {'wght': (400, 700)}),
    ):
        font = instancer.instantiateVariableFont(TTFont(args.sources / source), limits)
        font.flavor = 'woff2'
        font.save(OUT / file)
        keep.add(file)
        faces.append(face(family, file, weight, extra))

    for region in ('sc', 'tc'):
        han, punct = f'Covey Han {region.upper()}', f'Covey Punct {region.upper()}'
        for style, number, weight in WEIGHTS:
            source = args.sources / f'IBMPlexSans{region.upper()}-{style}.woff2'
            cmap = TTFont(source, lazy=True).getBestCmap()
            file = f'punct-{region}-{number}.woff2'
            jobs.append((source, PUNCTUATION, OUT / file, punct, style))
            faces.append(face(punct, file, weight, f'unicode-range:{css_range(PUNCTUATION)};'))
            for index, points in enumerate(slices(cmap, region)):
                file = f'han-{region}-{number}-{index:02d}.woff2'
                jobs.append((source, points, OUT / file, han, style))
                faces.append(face(han, file, weight, f'unicode-range:{css_range(points)};'))
    keep |= {job[2].name for job in jobs}
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(lambda job: write_subset(*job), jobs))
    (OUT / 'fonts.css').write_text('/* 由 scripts/fonts/build-ui-fonts.py 生成，不要手改。许可证见 ../licenses/。 */\n' + '\n'.join(faces) + '\n')
    stale = [path.name for path in OUT.iterdir() if path.name not in keep]
    total = sum((OUT / name).stat().st_size for name in keep)
    print(f'{len(keep)} 个文件，{total / 1e6:.1f} MB' + (f'；多余文件：{stale}' if stale else ''))


if __name__ == '__main__':
    main()
