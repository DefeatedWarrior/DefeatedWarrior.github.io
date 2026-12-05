#!/usr/bin/env python3
"""Put a firmware release (Ghostlight Node, Ghost Relay, OpenTheatreComms) on the flasher page.

    python3 flasher/sync_ghostlight_firmware.py DIR --tag vX.Y.Z
    python3 flasher/sync_ghostlight_firmware.py DIR --tag vX.Y.Z --project ghost-relay

DIR holds the release's flasher.json and its *-full.bin files, and the
*-ota.bin update files when the workflow downloads them (see
.github/workflows/ghostlight-firmware.yml and ghost-relay-firmware.yml).
This writes, under flasher/<project>/:

    boards.json              the boards and version the page lists
    manifests/<board>.json   one ESP Web Tools manifest per board
    firmware/*-full.bin      the images (the previous release's are removed)
    firmware/*-ota.bin       the update files, when DIR has them; boards.json
                             then gives each board's "ota_path" (the
                             Ghostlight Node web UI's update check uses it)

The images live on this site because browsers can't fetch GitHub release
downloads from another site (no CORS headers).
"""
import argparse
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

# project folder: (firmware repository, name in the manifests)
PROJECTS = {
    "ghostlight-node": ("https://github.com/DefeatedWarrior/ghostlight-node-firmware", "Ghostlight Node firmware"),
    "ghost-relay": ("https://github.com/DefeatedWarrior/ghost-relay", "Ghost Relay firmware"),
    "opentheatrecomms-beltpack": ("https://github.com/DefeatedWarrior/OpenTheatreComms-Firmware",
                                  "OpenTheatreComms beltpack firmware"),
}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("dir", help="folder with flasher.json and the *-full.bin files")
    p.add_argument("--tag", required=True, help="release tag, for example v1.1.0")
    p.add_argument("--project", default="ghostlight-node", choices=sorted(PROJECTS),
                   help="the flasher project (default ghostlight-node)")
    a = p.parse_args()
    repo, name = PROJECTS[a.project]
    out = os.path.join(HERE, a.project)

    with open(os.path.join(a.dir, "flasher.json"), encoding="utf-8") as f:
        rel = json.load(f)
    boards = rel.get("boards") or []
    if not boards:
        sys.exit("flasher.json lists no boards")
    for b in boards:
        if not os.path.isfile(os.path.join(a.dir, b["full"])):
            sys.exit(f"{b['full']} is missing from {a.dir}")

    fw = os.path.join(out, "firmware")
    man = os.path.join(out, "manifests")
    for d in (fw, man):
        if os.path.isdir(d):
            shutil.rmtree(d)
        os.makedirs(d)

    index = []
    for b in boards:
        shutil.copyfile(os.path.join(a.dir, b["full"]), os.path.join(fw, b["full"]))
        ota = b.get("ota", "")
        ota_path = ""
        if ota and os.path.isfile(os.path.join(a.dir, ota)):
            shutil.copyfile(os.path.join(a.dir, ota), os.path.join(fw, ota))
            ota_path = "firmware/" + ota
        manifest = {
            # What the install window calls it: the board's own "name" from
            # flasher.json when it has one (a release with test apps beside its
            # firmware), otherwise the project's name and the board.
            "name": b.get("name") or f"{name} ({b['board']})",
            "version": rel["version"],
            # A new install erases the whole flash: partition tables differ
            # between boards and releases, so old settings are not kept.
            "new_install_prompt_erase": False,
            # The firmware doesn't speak Improv; don't wait for it after
            # installing (setup is the page's "Set up over USB" tab).
            "new_install_improv_wait_time": 0,
            "builds": [{
                "chipFamily": b["chip_family"],
                "parts": [{"path": "../firmware/" + b["full"], "offset": 0}],
            }],
        }
        with open(os.path.join(man, b["board"] + ".json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)
            f.write("\n")
        entry = {
            "board": b["board"],
            "chip_family": b["chip_family"],
            "description": b.get("description", ""),
            "manifest": "manifests/" + b["board"] + ".json",
            "ota": ota,
        }
        if ota_path:
            entry["ota_path"] = ota_path
        index.append(entry)

    with open(os.path.join(out, "boards.json"), "w", encoding="utf-8") as f:
        json.dump({
            "tag": a.tag,
            "version": rel["version"],
            "release_url": f"{repo}/releases/tag/{a.tag}",
            "boards": index,
        }, f, indent=2)
        f.write("\n")
    print(f"{a.tag}: {len(index)} boards")


if __name__ == "__main__":
    main()
