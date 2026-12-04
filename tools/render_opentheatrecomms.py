#!/usr/bin/env python3
"""Render OpenTheatreComms's docs into projects/opentheatrecomms-beltpack/*.html.

The pages come from two repositories, cloned anywhere:

    python3 tools/render_opentheatrecomms.py --firmware PATH/OpenTheatreComms-Firmware \\
        --hardware PATH/OpenTheatreComms-Beltpack

The firmware's docs/*.md, the hardware README, the KiCad boards README and each board's README
become pages. The Design pages (parts list, printed parts) are not rendered from a repository:
they keep their text and get the new navigation. Images the pages use are copied to
assets/docimg/opentheatrecomms-beltpack/. A link to another rendered file goes to its page; any
other link into a repository goes to GitHub.

It also rewrites the docs index on the project page (between <!-- docs-index --> markers), the
project's section in docs.html and its entries in search-index.json.

The Markdown itself is rendered by render_wiki.py.
"""
import argparse
import html
import json
import posixpath
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_wiki import plain, render  # noqa: E402

SITE = Path(__file__).resolve().parent.parent
SLUG = "opentheatrecomms-beltpack"
NAME = "OpenTheatreComms Beltpack"
REPOS = {"fw": "DefeatedWarrior/OpenTheatreComms-Firmware", "hw": "DefeatedWarrior/OpenTheatreComms-Beltpack"}

# (group, page, nav label, repository, path, title or None for the file's own "# " heading)
PAGES = [
    ("Using it", "operating", "Operating guide", "fw", "docs/OPERATING.md", "Operating OpenTheatreComms"),
    ("Firmware", "architecture", "Architecture", "fw", "docs/ARCHITECTURE.md", None),
    ("Firmware", "protocol", "Protocol", "fw", "docs/PROTOCOL.md", None),
    ("Firmware", "bringup", "Bring-up guide", "fw", "docs/BRINGUP.md", None),
    ("Firmware", "decisions", "Decisions", "fw", "docs/DECISIONS.md", None),
    ("Hardware", "readme", "Hardware README", "hw", "README.md", None),
    ("Hardware", "kicad-boards", "KiCad boards", "hw", "kicad/README.md", None),
    ("Hardware", "main-pcb", "Main board", "hw", "kicad/main_pcb/README.md", None),
    ("Hardware", "top-pcb", "Top board", "hw", "kicad/top_pcb/README.md", "Beltpack top PCB"),
    ("Hardware", "pack-lid-pcb", "Pack lid board", "hw", "kicad/pack_lid_pcb/README.md", None),
    ("Hardware", "dock-contact-pcb", "Dock contact board", "hw", "kicad/dock_contact_pcb/README.md", None),
    ("Hardware", "xlr-carrier-pcb", "XLR carrier board", "hw", "kicad/xlr_carrier_pcb/README.md", None),
    ("Hardware", "base-pcb", "Base station carrier", "hw", "kicad/base_pcb/README.md", None),
    ("Hardware", "board-hand-off", "Board outlines (DXF)", "hw", "cad/out/kicad/README.md", None),
]
# Pages kept as they are, apart from their navigation.
KEEP = [("Design", "parts-list", "Parts list"), ("Design", "printed-parts", "Printed parts")]
# Pages that moved: the old file becomes a pointer to the new one.
MOVED = {"kicad-starter-pack": "kicad-boards"}

TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · {name}</title>
<meta name="description" content="{title}: documentation for {name}">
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
  <aside class="toc docs-nav">{nav}</aside>
  <article class="doc">
    <div class="crumbs"><a href="../../index.html">Home</a> / <a href="../{slug}.html">{name}</a> / {group}</div>
    <h1>{title}</h1>

    <div class="md">{body}</div>
    <div class="links"><a class="btn small" href="{source}">View source on GitHub</a></div>
    <nav class="pn">{pn}</nav>
  </article>
</div>

<footer>Open-source hardware and firmware by <a href="https://github.com/DefeatedWarrior">DefeatedWarrior</a>. Documentation pages are rendered from each project's repository.</footer>
</body>
</html>
"""

MOVED_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0; url={to}.html">
<link rel="canonical" href="{to}.html">
<title>Moved · {name}</title>
</head>
<body><p>This page moved to <a href="{to}.html">{to}.html</a>.</p></body>
</html>
"""


def fix_links(md, repo, path, page_of, images):
    """Point the Markdown's relative links and images at the site or at GitHub."""
    base = posixpath.dirname(path)

    def resolve(target):
        p, _, frag = target.partition("#")
        return posixpath.normpath(posixpath.join(base, p)) if p else path, frag

    def link(m):
        label, target = m.group(1), m.group(2)
        if re.match(r"[a-z]+:", target) or target.startswith("#"):
            return m.group(0)
        full, frag = resolve(target)
        if (repo, full) in page_of:
            href = page_of[(repo, full)] + ".html"
        else:
            kind = "tree" if target.split("#")[0].endswith("/") or "." not in posixpath.basename(full) else "blob"
            href = "https://github.com/%s/%s/main/%s" % (REPOS[repo], kind, full)
        return "[%s](%s%s)" % (label, href, "#" + frag if frag else "")

    def image(m):
        alt, src = m.group(1), m.group(2)
        if re.match(r"[a-z]+:", src):
            return m.group(0)
        full, _ = resolve(src)
        images.add((repo, full))
        return "![%s](../../assets/docimg/%s/%s)" % (alt, SLUG, full)

    out, fenced = [], False
    for line in md.split("\n"):
        if line.startswith("```"):
            fenced = not fenced
        elif not fenced:
            line = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", image, line)
            line = re.sub(r"(?<!!)\[([^\]]+)\]\(([^)\s]+)\)", link, line)
        out.append(line)
    return "\n".join(out)


def nav_html(entries, current, subs):
    nav = ['<a class="back" href="../../index.html#projects">← All projects</a>',
           '<a class="proj" href="../%s.html">%s</a>' % (SLUG, NAME)]
    last = None
    for group, page, label in entries:
        if group != last:
            nav.append("<h4>%s</h4>" % html.escape(group))
            last = group
        cur = ' class="cur"' if page == current else ""
        nav.append('<a%s href="%s.html">%s</a>' % (cur, page, html.escape(label)))
        if page == current and subs:
            nav.append('<div class="sub">%s</div>' % subs)
    return "\n".join(nav)


def pn_html(entries, i):
    pn = []
    if i > 0:
        pn.append('<a href="%s.html"><small>← Previous</small>%s</a>' % (entries[i - 1][1], html.escape(entries[i - 1][2])))
    else:
        pn.append("<span></span>")
    if i + 1 < len(entries):
        pn.append('<a class="r" href="%s.html"><small>Next →</small>%s</a>' % (entries[i + 1][1], html.escape(entries[i + 1][2])))
    return "".join(pn)


def doclist(entries, prefix, cls):
    parts, last = [], None
    for group, page, label in entries:
        if group != last:
            if parts:
                parts.append("</ul>")
            parts.append('<h3>%s</h3><ul class="%s">' % (html.escape(group), cls))
            last = group
        parts.append('<li><a href="%s%s.html">%s</a></li>' % (prefix, page, html.escape(label)))
    parts.append("</ul>")
    return "".join(parts)


def main():
    a = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    a.add_argument("--firmware", required=True, type=Path, help="a clone of OpenTheatreComms-Firmware")
    a.add_argument("--hardware", required=True, type=Path, help="a clone of OpenTheatreComms-Beltpack")
    args = a.parse_args()
    roots = {"fw": args.firmware, "hw": args.hardware}
    outdir = SITE / "projects" / SLUG
    page_of = {(repo, path): page for _g, page, _l, repo, path, _t in PAGES}
    entries = [(g, page, label) for g, page, label, *_ in PAGES] + KEEP

    rendered, images = {}, set()
    for group, page, label, repo, path, title in PAGES:
        src = (roots[repo] / path).read_text()
        m = re.match(r"# (.*)\n", src)
        body_md = src[m.end():] if m else src
        title = title or (m.group(1) if m else label)
        body, heads = render(fix_links(body_md, repo, path, page_of, images))
        source = "https://github.com/%s/blob/main/%s" % (REPOS[repo], path)
        rendered[page] = (group, title, body, heads, source)

    for i, (group, page, label) in enumerate(entries):
        if page in rendered:
            group, title, body, heads, source = rendered[page]
            subs = "".join('<a href="#%s">%s</a>' % h for h in heads)
            doc = TEMPLATE.format(title=html.escape(title), name=NAME, slug=SLUG, group=html.escape(group),
                                  nav=nav_html(entries, page, subs), body=body, source=source,
                                  pn=pn_html(entries, i))
        else:
            doc = (outdir / (page + ".html")).read_text()
            old = re.search(r'<aside class="toc docs-nav">(.*?)</aside>', doc, re.S)
            sub = re.search(r'<div class="sub">(.*?)</div>', old.group(1), re.S) if old else None
            doc = re.sub(r'<aside class="toc docs-nav">.*?</aside>',
                         lambda _m: '<aside class="toc docs-nav">%s</aside>'
                         % nav_html(entries, page, sub.group(1) if sub else ""), doc, count=1, flags=re.S)
            doc = re.sub(r'<nav class="pn">.*?</nav>', lambda _m: '<nav class="pn">%s</nav>' % pn_html(entries, i),
                         doc, count=1, flags=re.S)
        (outdir / (page + ".html")).write_text(doc)
    for old, new in MOVED.items():
        (outdir / (old + ".html")).write_text(MOVED_TEMPLATE.format(to=new, name=NAME))

    for repo, path in sorted(images):
        dst = SITE / "assets" / "docimg" / SLUG / path
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(roots[repo] / path, dst)

    # The docs index on the project page, the project's section in docs.html, the search index.
    pp = SITE / "projects" / (SLUG + ".html")
    t = pp.read_text()
    new_index = "<!-- docs-index -->" + doclist(entries, SLUG + "/", "doclist doc-index") + "<!-- /docs-index -->"
    t, n = re.subn(r"<!-- docs-index -->.*?<!-- /docs-index -->", lambda _m: new_index, t, flags=re.S)
    if n != 1:
        sys.exit("%s: no <!-- docs-index --> markers" % pp)
    pp.write_text(t)

    dp = SITE / "docs.html"
    t = dp.read_text()
    section = '<section class="section" id="%s"><h2><a href="projects/%s.html">%s</a></h2>%s</section>' % (
        SLUG, SLUG, NAME, doclist(entries, "projects/%s/" % SLUG, "doclist"))
    t, n = re.subn(r'<section class="section" id="%s">.*?</section>' % re.escape(SLUG), lambda _m: section, t,
                   flags=re.S)
    if n != 1:
        sys.exit("docs.html: no section for %s" % SLUG)
    dp.write_text(t)

    sp = SITE / "search-index.json"
    index = json.loads(sp.read_text())
    gone = {"projects/%s/%s.html" % (SLUG, p) for p in list(rendered) + list(MOVED)}
    index = [e for e in index if e.get("u") not in gone]
    for page, (group, title, body, _h, _s) in rendered.items():
        index.append({"t": title, "u": "projects/%s/%s.html" % (SLUG, page), "p": NAME, "g": group,
                      "x": plain(body)[:3500]})
    sp.write_text(json.dumps(index, ensure_ascii=False, separators=(",", ":")))
    print("rendered %d pages, kept %d, %d images" % (len(rendered), len(KEEP), len(images)))


if __name__ == "__main__":
    main()
