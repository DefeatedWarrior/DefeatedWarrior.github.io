#!/usr/bin/env python3
"""Render a project's wiki/*.md into projects/<slug>/*.html.

No dependencies. Handles the Markdown the wiki uses: headings, paragraphs,
lists, tables, block quotes, fenced code (indented too), **bold**, *italic*,
`code` and links.
The page order and groups come from wiki/_Sidebar.md.

    python3 tools/render_wiki.py ghost-relay /path/to/ghost-relay/wiki
"""
import html
import json
import re
import shutil
import sys
from pathlib import Path

PROJECTS = {
    "ghost-relay": {"name": "Ghost Relay", "repo": "DefeatedWarrior/ghost-relay"},
}

SITE = Path(__file__).resolve().parent.parent


def page_slug(stem):
    return "wiki-home" if stem == "Home" else stem.lower()


def anchor(text):
    t = re.sub(r"<[^>]+>", "", text).lower()
    t = re.sub(r"[^\w\- ]", "", t)
    return re.sub(r"\s+", "-", t.strip())


def inline(text):
    """Code spans become placeholders first, so they can sit inside links."""
    codes = []

    def keep(m):
        codes.append("<code>" + html.escape(m.group(1)) + "</code>")
        return "\x00%d\x00" % (len(codes) - 1)

    t = inline_plain(re.sub(r"`([^`]+)`", keep, text))
    return re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], t)


def inline_plain(text):
    t = html.escape(text, quote=False)

    def link(m):
        label, href = m.group(1), m.group(2)
        if not re.match(r"[a-z]+:", href):
            stem, _, frag = href.partition("#")
            if stem.endswith(".md"):
                href = page_slug(stem[:-3]) + ".html" + ("#" + frag if frag else "")
        return '<a href="%s">%s</a>' % (html.escape(href), label)

    t = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)",
               lambda m: '<img src="%s" alt="%s" loading="lazy">' % (html.escape(m.group(2)), m.group(1)), t)
    t = re.sub(r"(?<!!)\[([^\]]+)\]\(([^)\s]+)\)", link, t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", t)
    t = re.sub(r"(?<![\w*])\*(?![\s*])(.+?)(?<![\s*])\*(?![\w*])", r"<em>\1</em>", t)
    return t


def cells(line):
    return [c.strip() for c in line.strip().strip("|").split("|")]


def render(md):
    """Markdown body (without the h1) to HTML, plus the h2 list."""
    lines = md.split("\n")
    out, heads, i = [], [], 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        if line.lstrip().startswith("```"):
            # A fence can be indented (a code block under a list item): its lines lose that indent.
            ind = len(line) - len(line.lstrip())
            j = i + 1
            while j < len(lines) and not lines[j].lstrip().startswith("```"):
                j += 1
            code = [c[ind:] if not c[:ind].strip() else c.lstrip() for c in lines[i + 1:j]]
            out.append("<pre><code>" + html.escape("\n".join(code)) + "</code></pre>")
            i = j + 1
            continue
        m = re.match(r"(#{2,4}) (.*)", line)
        if m:
            level, text = len(m.group(1)), inline(m.group(2))
            aid = anchor(text)
            if level == 2:
                heads.append((aid, text))
            out.append('<h%d id="%s">%s</h%d>' % (level, aid, text, level))
            i += 1
            continue
        if line.startswith("|") and i + 1 < len(lines) and re.match(r"\|[\s\-:|]+\|$", lines[i + 1].strip()):
            head = cells(line)
            rows = []
            i += 2
            while i < len(lines) and lines[i].startswith("|"):
                rows.append(cells(lines[i]))
                i += 1
            t = ['<div class="tablewrap"><table>']
            if any(head):
                t.append("<thead><tr>" + "".join("<th>%s</th>" % inline(c) for c in head) + "</tr></thead>")
            t.append("<tbody>")
            for r in rows:
                t.append("<tr>" + "".join("<td>%s</td>" % inline(c) for c in r) + "</tr>")
            t.append("</tbody></table></div>")
            out.append("\n".join(t))
            continue
        if line.startswith(">"):
            body = []
            while i < len(lines) and lines[i].startswith(">"):
                body.append(lines[i][1:].strip())
                i += 1
            out.append("<blockquote>" + render("\n".join(body))[0] + "</blockquote>")
            continue
        m = re.match(r"(\s*)([-*]|\d+\.) ", line)
        if m:
            tag = "ol" if m.group(2)[0].isdigit() else "ul"
            # A numbered list carried on after a code block starts at its own number.
            start = ' start="%s"' % m.group(2)[:-1] if tag == "ol" and m.group(2) != "1." else ""
            items = []
            while i < len(lines) and lines[i].strip():
                lm = re.match(r"\s*(?:[-*]|\d+\.) (.*)", lines[i])
                if lm:
                    items.append(lm.group(1))
                elif items:
                    items[-1] += " " + lines[i].strip()
                i += 1
            out.append("<%s%s>%s</%s>" % (tag, start, "".join("<li>%s</li>" % inline(x) for x in items), tag))
            continue
        para = []
        while i < len(lines) and lines[i].strip() and not re.match(r"(#|\||>|\s*```|\s*(?:[-*]|\d+\.) )", lines[i]):
            para.append(lines[i].strip())
            i += 1
        # One inline pass over the whole paragraph, so bold and links can run across lines. A line
        # that is all bold (FAQ questions) ends with a line break.
        text = ""
        for k, p in enumerate(para):
            text += p
            if k + 1 < len(para):
                text += "\n" if re.fullmatch(r"\*\*.+\*\*", p) else " "
        out.append("<p>%s</p>" % inline(text).replace("\n", "<br>"))
    return "\n".join(out), heads


def read_sidebar(wiki):
    """[(group or None, stem, label)] in sidebar order."""
    pages, group = [], None
    for line in (wiki / "_Sidebar.md").read_text().split("\n"):
        m = re.fullmatch(r"\*\*(.+)\*\*", line.strip())
        if m:
            group = m.group(1)
            continue
        m = re.search(r"\[([^\]]+)\]\(([^)]+)\.md\)", line)
        if m:
            pages.append((group, m.group(2), "Wiki home" if m.group(2) == "Home" else m.group(1)))
    return pages


def plain(html_text):
    t = re.sub(r"<[^>]+>", " ", html_text)
    return re.sub(r"\s+", " ", html.unescape(t)).strip()


def main():
    if len(sys.argv) != 3 or sys.argv[1] not in PROJECTS:
        sys.exit(__doc__)
    slug, wiki = sys.argv[1], Path(sys.argv[2])
    proj = PROJECTS[slug]
    name, repo = proj["name"], proj["repo"]
    pages = read_sidebar(wiki)
    outdir = SITE / "projects" / slug
    outdir.mkdir(parents=True, exist_ok=True)
    if (wiki / "images").is_dir():
        shutil.copytree(wiki / "images", outdir / "images", dirs_exist_ok=True)

    rendered = []
    for group, stem, label in pages:
        src = (wiki / (stem + ".md")).read_text()
        m = re.match(r"# (.*)\n", src)
        title = label if stem == "Home" else (m.group(1) if m else label)
        body, heads = render(src[m.end():] if m else src)
        rendered.append((group, stem, label, title, body, heads))

    footer_md = (wiki / "_Footer.md").read_text().strip() if (wiki / "_Footer.md").exists() else ""

    for n, (group, stem, label, title, body, heads) in enumerate(rendered):
        nav = ['<a class="back" href="../../index.html#projects">← All projects</a>',
               '<a class="proj" href="../%s.html">%s</a>' % (slug, name)]
        last_group = object()
        for g, s, lab, _t, _b, hs in rendered:
            if g != last_group:
                nav.append("<h4>%s</h4>" % html.escape(g or "Wiki"))
                last_group = g
            cur = ' class="cur"' if s == stem else ""
            nav.append('<a%s href="%s.html">%s</a>' % (cur, page_slug(s), html.escape(lab)))
            if s == stem and hs:
                nav.append('<div class="sub">%s</div>' % "".join('<a href="#%s">%s</a>' % h for h in hs))
        pn = []
        if n > 0:
            p = rendered[n - 1]
            pn.append('<a href="%s.html"><small>← Previous</small>%s</a>' % (page_slug(p[1]), html.escape(p[2])))
        if n + 1 < len(rendered):
            p = rendered[n + 1]
            pn.append('<a class="r" href="%s.html"><small>Next →</small>%s</a>' % (page_slug(p[1]), html.escape(p[2])))
        foot = ('<p class="wiki-foot">%s</p>' % inline(footer_md)) if footer_md else ""
        doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{html.escape(title)} · {name}</title>
<meta name="description" content="{html.escape(title)}: documentation for {name}">
<link rel="stylesheet" href="../../assets/style.css">
</head>
<body>
<header class="site-header"><div class="in">
  <a class="brand" href="../../index.html"><span class="bulb"></span>DefeatedWarrior</a>
  <nav>
    <a href="../../index.html#projects">Projects</a><a href="../../docs.html">Docs</a><a href="../../flasher.html">Flasher</a><a href="https://github.com/DefeatedWarrior">GitHub</a>
    <form class="search" action="../../search.html" method="get" role="search"><input type="search" name="q" placeholder="Search docs…" aria-label="Search docs"></form>
  </nav>
</div></header>

<div class="page">
  <aside class="toc docs-nav">{chr(10).join(nav)}</aside>
  <article class="doc">
    <div class="crumbs"><a href="../../index.html">Home</a> / <a href="../{slug}.html">{name}</a> / Wiki</div>
    <h1>{html.escape(title)}</h1>
    <div class="md">{body}{foot}</div>
    <div class="links"><a class="btn small" href="https://github.com/{repo}/blob/main/wiki/{stem}.md">View source on GitHub</a></div>
    <nav class="pn">{"".join(pn)}</nav>
  </article>
</div>

<footer>Open-source hardware and firmware by <a href="https://github.com/DefeatedWarrior">DefeatedWarrior</a>. Documentation pages are rendered from each project's repository.</footer>
</body>
</html>
"""
        (outdir / (page_slug(stem) + ".html")).write_text(doc)

    # Docs index: the project page (marker comments) and docs.html (section).
    def doclist(prefix, cls):
        parts, last = [], object()
        for g, s, lab, *_ in rendered:
            if g != last:
                if parts:
                    parts.append("</ul>")
                parts.append('<h3>%s</h3><ul class="%s">' % (html.escape(g or "Wiki"), cls))
                last = g
            parts.append('<li><a href="%s%s.html">%s</a></li>' % (prefix, page_slug(s), html.escape(lab)))
        parts.append("</ul>")
        return "".join(parts)

    pp = SITE / "projects" / (slug + ".html")
    text = pp.read_text()
    block = ('<!-- wiki-index -->\n<h2 id="docs-index">Documentation</h2><p>The wiki, rendered from the repository.</p>'
             + doclist(slug + "/", "doclist doc-index") + "\n<!-- /wiki-index -->")
    if "<!-- wiki-index -->" in text:
        text = re.sub(r"<!-- wiki-index -->.*?<!-- /wiki-index -->", lambda _: block, text, flags=re.S)
    else:
        text = text.replace("  </article>", block + "\n  </article>", 1)
    pp.write_text(text)

    dp = SITE / "docs.html"
    text = dp.read_text()
    section = ('<section class="section" id="%s"><h2><a href="projects/%s.html">%s</a></h2>%s</section>'
               % (slug, slug, name, doclist("projects/%s/" % slug, "doclist")))
    pat = r'<section class="section" id="%s">.*?</section>' % re.escape(slug)
    if re.search(pat, text, flags=re.S):
        text = re.sub(pat, lambda _: section, text, flags=re.S)
    else:
        text = text.replace('<section class="section" id="ghostlight-node">', section + '<section class="section" id="ghostlight-node">', 1)
    dp.write_text(text)

    sp = SITE / "search-index.json"
    index = json.loads(sp.read_text())
    index = [e for e in index if not e.get("u", "").startswith("projects/%s/" % slug)]
    for g, s, lab, title, body, _h in rendered:
        index.append({"t": title, "u": "projects/%s/%s.html" % (slug, page_slug(s)), "p": name, "g": "Wiki",
                      "x": plain(body)[:2000]})
    sp.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))
    print("rendered %d pages into projects/%s/" % (len(rendered), slug))


if __name__ == "__main__":
    main()
