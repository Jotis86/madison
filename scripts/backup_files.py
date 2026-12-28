"""The file part of scripts/backup and scripts/restore. Both run it as root in a container of the agent image, without a
network and without a key; nothing of it runs on the computer itself.

  pack <newest migration> [<most GB>]   stdin: the dump of the database. stdout: the backup.
  check <newest migration>              stdin: a backup. Reads all of it, and refuses one that is damaged, has a path that a
                                        backup never has, or is from a newer Madison. stdout: when it was made, and its version.

A backup is a .tar.gz with: manifest.json, database.dump, data/... (ALLOWED), company/...
"""
import gzip
import io
import json
import os
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import time
import zlib

FORMAT = 1
STORE = "service/.local/share/madison-agentd"
# What a chat needs to continue, under /data. Nothing else of the volume goes into a backup: the rest is made again, or is
# a login (claude/.claude/.credentials.json, a browser profile).
ALLOWED = (
    f"{STORE}/agentd.db",
    f"{STORE}/agentd.db-wal",
    f"{STORE}/worktrees",
    f"{STORE}/agent-base",
    f"{STORE}/chat-images",
    "claude/.claude/projects",
    "work/chats",
)
SECRET_NAMES = re.compile(r"\.env(?!\.(example|sample|template|dist|defaults)$)(\..*)?|\.envrc|\.credentials\.json|\.git-credentials|\.netrc", re.I)
# In a git config: the login in a web address, and the settings that hold a key themselves. The agent can write any text there, so each
# of these reads a text once, and never again from each of its words. `*+` keeps no way back, which would need memory for each sign.
URL_LOGIN = re.compile(rb'((?:https?|ftps?|socks(?:(?!socks)\w)*+)://)[^/\s"]*@', re.I)
SECRET_SETTING = re.compile(rb"\s*(\[[^\]]*\]\s*)?(?!askpass\b)[\w.-]{0,60}(extraheader|pass|token|secret|api-?key)[\w-]{0,60}\s*=", re.I)


# Other ways to give git a password: a command in the setting, and a proxy without http://.
SECRET_COMMAND = re.compile(rb"""\s*(\[[^\]]*\]\s*)?(helper\s*=\s*"?!|sshcommand\s*=.*pass)""", re.I)
# Where no login follows, the text up to the next `proxy` that can start one stays as it is.
PROXY_LOGIN = re.compile(rb'(proxy\s*=\s*"?)(?:[^/\s"@]*@|((?:(?!proxy=?(?:[/\s"]|$))[^/\s"@])*+))', re.I)
# The agent can make any file in a chat. One with a longer path cannot be written back, and a huge one can be empty space.
LONGEST_PATH = 3000
LARGEST_CHAT_FILE = 1 << 30
# Far above what git writes: they are read at once, in memory.
LARGEST_GIT_CONFIG = 10 << 20
LARGEST_GIT_LOG = 100 << 20
# All files together: Madison is off while they are read. MADISON_BACKUP_MAX_GB sets another number.
MOST_GB = 100
NOT_BROUGHT_BACK = (
    "A restore does not bring these files back. Copy the ones that you need to a safe place yourself. A path that starts with company/ is in "
    "your company folder. For one that starts with data/: docker compose cp agent:/<path> ."
)


class Refused(Exception):
    pass


def is_git_config(parts):
    """`config` files of git; a branch can have that name too."""
    if ".git" not in parts:
        return False
    inside = parts[parts.index(".git") + 1 :]
    return inside[-1:] in (["config"], ["config.worktree"]) and not {"refs", "logs"} & set(inside)


def is_git_log(parts):
    """The log of a branch keeps the web address of a `git pull <address>`, also with a login in it."""
    return ".git" in parts and "logs" in parts[parts.index(".git") + 1 :]


def clean_git_config(text):
    """The config without its keys and logins."""
    kept, dropping = [], False
    for line in text.splitlines(keepends=True):
        goes_on = line.rstrip(b"\r\n").endswith(b"\\")
        if dropping:
            dropping = goes_on
            continue
        found = SECRET_SETTING.match(line) or SECRET_COMMAND.match(line)
        if found:
            dropping = goes_on
            if found[1]:
                kept.append(found[1].rstrip() + b"\n")
            continue
        kept.append(PROXY_LOGIN.sub(rb"\1\2", URL_LOGIN.sub(rb"\1", line)))
    return b"".join(kept)


def why_not(name, info):
    """Why a file or folder is not in the backup, or None."""
    parts = name.split("/")
    if SECRET_NAMES.fullmatch(parts[-1]) or parts[-2:] == [".git", "credentials"]:
        return f"it can hold a key: {name}"
    if len(os.fsencode(name)) > LONGEST_PATH:
        return f"its path is too long: {name[:200]}..."
    if not stat.S_ISREG(info.st_mode):
        return None
    if name.startswith("data/work/chats/") and info.st_size > LARGEST_CHAT_FILE:
        return f"it is larger than 1 GB: {name}"
    if is_git_config(parts) and info.st_size > LARGEST_GIT_CONFIG:
        return f"these git settings are larger than 10 MB: {name}"
    if is_git_log(parts) and info.st_size > LARGEST_GIT_LOG:
        return f"this git log is larger than 100 MB: {name}"
    return None


def walk(top, name):
    """Each file, folder and link of a tree, with why it is not in the backup (then nothing below it comes). A link is never followed."""
    waiting = [(top, name)]
    while waiting:
        path, name = waiting.pop()
        info = os.lstat(path)
        why = why_not(name, info)
        yield path, name, info, why
        if why is None and stat.S_ISDIR(info.st_mode):
            waiting += [(os.path.join(path, child), f"{name}/{child}") for child in sorted(os.listdir(path), reverse=True)]


def trees(data, company):
    """The parts of a backup: where each one is, and its name there."""
    for path in ALLOWED:
        full = os.path.join(data, path)
        if os.path.lexists(full):
            if os.path.islink(full):
                raise Refused(f"{full} is a link")
            yield full, f"data/{path}"
    yield os.path.realpath(company), "company"


def refuse_too_large(data, company, most):
    """Adds up the sizes before anything is read. The size of a file can be empty space, which the backup reads too."""
    sizes = {}
    for top, start in trees(data, company):
        for _, name, info, why in walk(top, start):
            if why is None and stat.S_ISREG(info.st_mode):
                folder = "/".join(name.split("/")[: start.count("/") + 2])
                sizes[folder] = sizes.get(folder, 0) + info.st_size
    total = sum(sizes.values())
    if total <= most << 30:
        return
    in_gb = lambda size, least=1: f"{max(round(size / (1 << 30)), least)} GB"
    largest = sorted(sizes.items(), key=lambda item: -item[1])[:3]
    raise Refused(
        f"the files of Madison are {in_gb(total, most + 1)}, and a backup takes up to {most} GB. The largest folders: "
        + ", ".join(f"{ascii(name[:200])[1:-1]} ({in_gb(size)})" for name, size in largest)
        + ". To take all of it, put a higher number in front of the same command: "
        f"MADISON_BACKUP_MAX_GB={((total >> 30) // 100 + 1) * 100} scripts/backup. This works in front of an update too"
    )


def add_tree(tar, top, name, note):
    """Adds a file or folder. Plain files, folders and links only: a link stays a link. False when it left something out."""
    whole = True
    for path, name, _, why in walk(top, name):
        parts = name.split("/")
        if why is not None:
            note(f"Not in the backup, {why}")
            whole = False
            continue
        # Else a second name of a file becomes a link to the first, which can be one that is left out.
        tar.inodes.clear()
        info = tar.gettarinfo(path, name)
        if info is None or not (info.isreg() or info.isdir() or info.issym()):
            continue
        # The right to run as the owner of a file is never kept; a folder keeps its group and its sticky bit.
        info.mode &= 0o3777 if info.isdir() else 0o777
        if info.isreg():
            with open(path, "rb") as file:
                if is_git_config(parts) or is_git_log(parts):
                    text = file.read()
                    clean = clean_git_config(text) if is_git_config(parts) else URL_LOGIN.sub(rb"\1", text)
                    if clean != text:
                        note(f"Without the login or key that is in it: {name}")
                    info.size = len(clean)
                    file = io.BytesIO(clean)
                tar.addfile(info, file)
            continue
        tar.addfile(info)
    return whole


def pack(dump, out, newest, version, data="/data", company="/company", note=lambda line: None, most=MOST_GB):
    if not os.path.isfile(os.path.join(data, ALLOWED[0])):
        raise Refused("there are no chats of the agent service in its volume. Start Madison once first")
    with tempfile.TemporaryFile() as spool:
        shutil.copyfileobj(dump, spool)
        size = spool.tell()
        if size == 0:
            raise Refused("the database gave no data")
        refuse_too_large(data, company, most)
        spool.seek(0)
        with gzip.GzipFile(fileobj=out, mode="wb", compresslevel=6) as zipped, tarfile.open(
            fileobj=zipped, mode="w|", format=tarfile.GNU_FORMAT, encoding="utf-8", errors="surrogateescape"
        ) as tar:
            manifest = {"format": FORMAT, "madison": version, "newestMigration": newest, "created": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())}
            text = json.dumps(manifest, indent=2).encode()
            for name, length, file in (("manifest.json", len(text), io.BytesIO(text)), ("database.dump", size, spool)):
                info = tarfile.TarInfo(name)
                info.size, info.mode, info.mtime = length, 0o600, int(time.time())
                tar.addfile(info, file)
            whole = [add_tree(tar, top, name, note) for top, name in trees(data, company)]
    if not all(whole):
        note(NOT_BROUGHT_BACK)


def numbers(version):
    return [int(part) for part in re.findall(r"\d+", version.split("-")[0])]


def check(file, newest, version):
    """Reads the whole backup; returns its manifest."""
    links, seen, manifest = set(), set(), None
    try:
        with gzip.GzipFile(fileobj=file, mode="rb") as zipped:
            with tarfile.open(fileobj=zipped, mode="r|", encoding="utf-8", errors="surrogateescape") as tar:
                for info in tar:
                    name = info.name
                    if manifest is None:
                        if name != "manifest.json" or info.size > 10_000:
                            raise Refused("this is not a backup of Madison")
                        manifest = json.load(tar.extractfile(info))
                        if manifest["format"] != FORMAT:
                            raise Refused("this backup has another format. Use the Madison version that made it")
                        if int(manifest["newestMigration"]) > newest or numbers(manifest["madison"]) > numbers(version):
                            raise Refused("this backup is from a newer Madison than the one here. Update Madison first")
                        continue
                    parts = name.split("/")
                    known = name in ("database.dump", "company") or name.startswith("company/") or any(name == f"data/{path}" or name.startswith(f"data/{path}/") for path in ALLOWED)
                    through_link = any("/".join(parts[:end]) in links for end in range(1, len(parts)))
                    if not known or through_link or name in seen or {"", ".", ".."} & set(parts) or not (info.isreg() or info.isdir() or info.issym()) or (info.mode & stat.S_ISUID):
                        raise Refused(f"this backup has a path that a backup never has: {name!r}")
                    if info.issym():
                        links.add(name)
                    seen.add(name)
            # To the end of the file, where its checksum is.
            while zipped.read(1 << 20):
                pass
    except (OSError, EOFError, zlib.error, tarfile.TarError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise Refused(f"this file is damaged, or not a backup of Madison ({error})") from error
    if not {"database.dump", f"data/{ALLOWED[0]}", "company"} <= seen:
        raise Refused("this backup is not complete")
    return manifest


def main():
    command, newest = sys.argv[1], int(sys.argv[2])
    with open("/app/apps/server/package.json", encoding="utf-8") as file:
        version = json.load(file)["version"]
    if command == "pack":
        most = int(sys.argv[3]) if len(sys.argv) > 3 else MOST_GB
        pack(sys.stdin.buffer, sys.stdout.buffer, newest, version, note=lambda line: print(ascii(line)[1:-1], file=sys.stderr), most=most)
    elif command == "check":
        manifest = check(sys.stdin.buffer, newest, version)
        # It is shown in a terminal.
        print(re.sub(r"[^\w ,.:+-]", "?", f"{manifest.get('created')}, Madison {manifest['madison']}")[:100])


if __name__ == "__main__":
    try:
        main()
    except Refused as error:
        sys.exit(f"Stopped: {error}.")
