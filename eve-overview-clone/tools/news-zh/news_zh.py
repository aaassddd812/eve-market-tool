# 官网动态的中文译文（站点根目录 ccp-news-zh.json）怎么做出来的：站长要翻的时候整批翻一次，平时新文章保持英文原文。
#
#   1. 下载官网 RSS 到一个空目录（只当数据读）：rss.xml、rss_offers.xml、rss_in-game-events.xml、rss_patch-notes.xml、rss_new-features.xml、rss_community.xml
#        （https://www.eveonline.com/rss 与 /rss/<分类>）
#   2. python3 -I news_zh.py prep <rss 目录> <工作目录> [--skip ccp-news-zh.json]
#        把每篇文章清洗成只含排版标签的 HTML（和 js/ccp-news.js 的 cleanNode 同一套白名单，补上浏览器的隐式闭合），
#        按顶层段落 / 列表 / 表格切成约 9000 字符一块：<工作目录>/aNN-CC.html；index.json 是文章列表；--skip 跳过已经翻过的文章
#   3. python3 -I news_zh.py glossary <i18n/names-en.json> <工作目录>      生成 glossary.tsv（英文名<TAB>官方中文名，物品 / 舰船 / 势力 / 星系等）
#      python3 -I news_zh.py batches <工作目录> 8                          把块平均分成 8 批（batchN.txt），给几个翻译并行做
#   4. 翻译：每块译成 <工作目录>/zh/aNN-CC.html——只翻标签之间的文字，标签和属性一个不改；游戏名称查 glossary.tsv；
#      资料片 / 活动名、人名、军团联盟名、版本号保留英文。标题写进 <工作目录>/titles.json（{ "aNN": "中文标题" }）
#   5. python3 -I news_zh.py check <工作目录> [块编号…]     标签序列必须和原文一模一样（表格行列、链接都不能变），并列出疑似漏翻的大段英文
#   6. python3 -I news_zh.py assemble <工作目录> <输出 json> [--merge 旧的 ccp-news-zh.json]
#        每篇文章的块全部通过检查才收进去；--merge 保留旧文件里已有的译文（只追加新翻的）
#   ccp-news-zh.json 每次都向服务器确认有没有新版（fetch no-cache），换文件不用改 ?v=
import sys, os, re, json, html, glob
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse
import xml.etree.ElementTree as ET
sys.dont_write_bytecode = True

SITE = 'https://www.eveonline.com'
FEEDS = ['rss.xml', 'rss_offers.xml', 'rss_in-game-events.xml', 'rss_patch-notes.xml', 'rss_new-features.xml', 'rss_community.xml']
KEEP = {'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'a', 'strong', 'em', 'b', 'i', 'u', 's',
        'br', 'hr', 'img', 'blockquote', 'figure', 'figcaption', 'code', 'pre', 'sup', 'sub', 'span', 'div'}
DROP = {'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'link', 'meta', 'svg', 'math', 'video', 'audio', 'source', 'noscript', 'template'}
VOID = {'br', 'hr', 'img', 'input', 'link', 'meta', 'source', 'embed'}
BLOCKS = ('p', 'h1', 'h2', 'h3', 'h4', 'h5', 'ul', 'ol', 'table', 'blockquote', 'figure', 'pre')


# ---------- 清洗 ----------
class Node:
    def __init__(self, tag, attrs=None):
        self.tag, self.attrs, self.kids = tag, attrs or {}, []


class Parser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node('#root')
        self.stack = [self.root]
        self.drop = 0

    def handle_starttag(self, tag, attrs):
        if self.drop:
            if tag in DROP and tag not in VOID: self.drop += 1
            return
        if tag in DROP:
            if tag not in VOID: self.drop = 1
            return
        self.implied(tag)
        n = Node(tag, dict(attrs))
        self.stack[-1].kids.append(n)
        if tag not in VOID: self.stack.append(n)

    # 浏览器的隐式闭合：块级元素开始时关掉还开着的 <p>；新 <li> 关掉上一个 <li>；<tr> / <td> 同理
    def close_to(self, target, stops):
        for i in range(len(self.stack) - 1, 0, -1):
            t = self.stack[i].tag
            if t in target:
                del self.stack[i:]
                return
            if t in stops:
                return

    def implied(self, tag):
        if tag in ('p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'ul', 'ol', 'table', 'blockquote', 'hr', 'pre', 'figure'):
            self.close_to({'p'}, {'li', 'td', 'th', 'table', 'blockquote', 'div', 'ul', 'ol', 'figure', 'button'})
        if tag == 'li':
            self.close_to({'li'}, {'ul', 'ol', 'table'})
        if tag == 'tr':
            self.close_to({'tr'}, {'table', 'thead', 'tbody', 'tfoot'})
        if tag in ('td', 'th'):
            self.close_to({'td', 'th'}, {'tr', 'table'})
        if tag in ('thead', 'tbody', 'tfoot'):
            self.close_to({'thead', 'tbody', 'tfoot'}, {'table'})

    def handle_endtag(self, tag):
        if self.drop:
            if tag in DROP: self.drop -= 1
            return
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if not self.drop: self.stack[-1].kids.append(data)


def render(n):
    if isinstance(n, str):
        return html.escape(n, quote=False)
    inner = ''.join(render(k) for k in n.kids)
    t = n.tag
    if t == '#root' or t not in KEEP or t in ('span', 'div'):   # span / div 只是包装，去掉
        return inner
    if t == 'img':
        src = n.attrs.get('src') or ''
        u = urljoin(SITE, 'https:' + src if src.startswith('//') else src)
        return '<img src="%s">' % html.escape(u) if urlparse(u).scheme == 'https' else ''
    if t in VOID:
        return '<%s>' % t
    a = ''
    if t == 'a' and n.attrs.get('href'):
        u = urljoin(SITE + '/news/', n.attrs['href'])
        if urlparse(u).scheme in ('http', 'https'): a = ' href="%s"' % html.escape(u)
    if t in ('p', 'li', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5') and not inner.strip():
        return '' if t in ('p', 'h1', 'h2', 'h3', 'h4', 'h5') else '<%s></%s>' % (t, t)
    return '<%s%s>%s</%s>' % (t, a, inner, t)


def clean(desc):
    p = Parser()
    p.feed(desc)
    p.close()
    out = re.sub(r'[ \t\r\f\v]+', ' ', render(p.root))
    return re.sub(r'\s*\n\s*', '\n', out).strip()


def chunks(h, limit=9000):
    parts, depth, cur = [], 0, ''
    for tk in re.split(r'(<[^>]+>)', h):
        if not tk: continue
        m = re.match(r'<(/?)(\w+)', tk)
        if m and m.group(2) in BLOCKS:
            if not m.group(1):
                if depth == 0 and cur.strip(): parts.append(cur); cur = ''
                depth += 1
                cur += tk
            else:
                depth -= 1
                cur += tk
                if depth == 0: parts.append(cur); cur = ''
            continue
        cur += tk
    if cur.strip(): parts.append(cur)
    out, buf = [], ''
    for p in parts:
        if buf and len(buf) + len(p) > limit: out.append(buf); buf = ''
        buf += p + '\n'
    if buf.strip(): out.append(buf)
    return out


def opt(args, name):
    return args[args.index(name) + 1] if name in args else None


def cmd_prep(args):
    src, work = args[0], args[1]
    skip = set(json.load(open(opt(args, '--skip'), encoding='utf-8')).get('items', {})) if opt(args, '--skip') else set()
    os.makedirs(os.path.join(work, 'zh'), exist_ok=True)
    arts = {}
    for fn in FEEDS:
        for it in ET.parse(os.path.join(src, fn)).getroot().iter('item'):
            link = it.findtext('link').strip()
            if link in arts or link in skip: continue
            arts[link] = {'link': link, 'title': it.findtext('title').strip(), 'html': clean(it.findtext('description') or '')}
    index = []
    for n, a in enumerate(sorted(arts.values(), key=lambda a: -len(a['html']))):
        aid = 'a%02d' % n
        cs = chunks(a['html']) if a['html'] else []
        for ci, c in enumerate(cs):
            open(os.path.join(work, '%s-%02d.html' % (aid, ci)), 'w', encoding='utf-8').write(c)
        index.append({'id': aid, 'link': a['link'], 'title': a['title'], 'chunks': len(cs), 'len': len(a['html'])})
        print(aid, len(cs), len(a['html']), a['title'][:60])
    json.dump(index, open(os.path.join(work, 'index.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('文章 %d 篇（跳过已翻 %d 篇），块 %d' % (len(index), len(skip), sum(x['chunks'] for x in index)))


def cmd_glossary(args):
    d = json.load(open(args[0], encoding='utf-8'))   # { 中文: 英文 }
    rev = {}
    for zh, en in d.items(): rev.setdefault(en, []).append(zh)
    with open(os.path.join(args[1], 'glossary.tsv'), 'w', encoding='utf-8') as f:
        for en in sorted(rev, key=str.lower): f.write(en + '\t' + ' / '.join(rev[en]) + '\n')
    print(len(rev), '条')


def cmd_batches(args):
    work, n = args[0], int(args[1])
    sizes = [(os.path.basename(f)[:-5], os.path.getsize(f)) for f in sorted(glob.glob(os.path.join(work, 'a*.html')))]
    target = sum(s for _, s in sizes) / n
    batches, acc = [[]], 0
    for cid, s in sizes:
        if acc >= target * len(batches) and len(batches) < n: batches.append([])
        batches[-1].append(cid); acc += s
    for i, b in enumerate(batches):
        open(os.path.join(work, 'batch%d.txt' % (i + 1)), 'w').write('\n'.join(b) + '\n')
        print(i + 1, len(b), b[0], '…', b[-1])


TAG = re.compile(r'<[^>]+>')


def check(work, cid):
    dst = os.path.join(work, 'zh', cid + '.html')
    if not os.path.exists(dst): return ['没有译文']
    a, b = open(os.path.join(work, cid + '.html'), encoding='utf-8').read(), open(dst, encoding='utf-8').read()
    errs = []
    ta, tb = [re.sub(r'\s+', ' ', t) for t in TAG.findall(a)], [re.sub(r'\s+', ' ', t) for t in TAG.findall(b)]
    if ta != tb:
        diff = next((i for i, (x, y) in enumerate(zip(ta, tb)) if x != y), None)
        errs.append('标签数量不一致：原文 %d 个，译文 %d 个' % (len(ta), len(tb)) if diff is None else '标签不一致：第 %d 个标签，原文 %s，译文 %s' % (diff + 1, ta[diff][:120], tb[diff][:120]))
    for t in (html.unescape(x).strip() for x in TAG.split(b) if x.strip()):
        plain = re.sub(r'https?://\S+', '', t)
        if re.search(r'[一-鿿]', plain):
            run = max((len(m) for m in re.findall(r"(?:[A-Za-z][A-Za-z'’\-]*[ ,.:;!?()]*){9,}", plain)), default=0)
            if run > 80: errs.append('可能漏翻：' + plain[:100])
        elif len(re.findall(r'[A-Za-z]{3,}', plain)) >= 7:
            errs.append('可能漏翻：' + plain[:100])
    if '�' in b: errs.append('有乱码字符')
    return errs


def cmd_check(args):
    work = args[0]
    ids = args[1:] or sorted(os.path.basename(p)[:-5] for p in glob.glob(os.path.join(work, 'a*.html')))
    bad = 0
    for cid in ids:
        e = check(work, cid)
        if e:
            bad += 1
            print(cid, '：')
            for x in e[:8]: print('   ', x)
        else:
            print(cid, '通过')
    print('不通过 %d / %d' % (bad, len(ids)))


def cmd_assemble(args):
    work, out = args[0], args[1]
    idx = json.load(open(os.path.join(work, 'index.json'), encoding='utf-8'))
    titles = json.load(open(os.path.join(work, 'titles.json'), encoding='utf-8'))
    items = json.load(open(opt(args, '--merge'), encoding='utf-8')).get('items', {}) if opt(args, '--merge') else {}
    kept = len(items)
    for a in idx:
        ids = ['%s-%02d' % (a['id'], i) for i in range(a['chunks'])]
        bad = [(c, e) for c, e in ((c, check(work, c)) for c in ids) if e]
        if bad or a['id'] not in titles:
            print('没收录', a['id'], a['title'][:50], bad[0] if bad else '没有标题译文')
            continue
        items[a['link']] = {'t': titles[a['id']], 'b': '\n'.join(open(os.path.join(work, 'zh', c + '.html'), encoding='utf-8').read().strip() for c in ids)}
    s = json.dumps({'items': items}, ensure_ascii=False, separators=(',', ':'))
    open(out, 'w', encoding='utf-8').write(s)
    print('共 %d 篇（原有 %d），%d 字节' % (len(items), kept, len(s.encode('utf-8'))))


if __name__ == '__main__':
    cmds = {'prep': cmd_prep, 'glossary': cmd_glossary, 'batches': cmd_batches, 'check': cmd_check, 'assemble': cmd_assemble}
    if len(sys.argv) < 3 or sys.argv[1] not in cmds:
        print(__doc__ or '用法见文件开头的注释')
        sys.exit(1)
    cmds[sys.argv[1]](sys.argv[2:])
