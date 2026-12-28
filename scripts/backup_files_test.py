"""python3 scripts/backup_files_test.py"""
import gzip
import io
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest

sys.dont_write_bytecode = True
from backup_files import ALLOWED, STORE, Refused, check, clean_git_config, pack, refuse_too_large

NOT_BROUGHT_BACK = (
    "A restore does not bring these files back. Copy the ones that you need to a safe place yourself. A path that starts with company/ is in "
    "your company folder. For one that starts with data/: docker compose cp agent:/<path> ."
)

LOGIN = "x-access-token:" + "not-a-real-one"


def write(path, text="x", mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        file.write(text)
    os.chmod(path, mode)


def archive(*members, manifest='{"format": 1, "madison": "0.1.0", "newestMigration": 5, "created": "now"}'):
    """A backup made by hand. A member is a name, or a TarInfo."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w:gz") as tar:
        for member in ("manifest.json", "database.dump", f"data/{ALLOWED[0]}", "company", *members):
            info = member if isinstance(member, tarfile.TarInfo) else tarfile.TarInfo(member)
            text = manifest.encode() if info.name == "manifest.json" else b""
            info.size = len(text)
            tar.addfile(info, io.BytesIO(text))
    return out.getvalue()


def huge(path, size):
    """A file of this size that takes no space on the disk."""
    write(path, "")
    os.truncate(path, size)


def link(name, target, kind=tarfile.SYMTYPE):
    info = tarfile.TarInfo(name)
    info.type, info.linkname = kind, target
    return info


class Backup(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.data, self.company = f"{folder.name}/data", f"{folder.name}/company"
        self.notes = []
        write(f"{self.data}/{STORE}/agentd.db", "chats")
        write(f"{self.data}/claude/.claude/projects/chat/one.jsonl", "{}")
        write(f"{self.data}/work/chats/one/CLAUDE.md")
        write(f"{self.company}/madison.yaml", "name: Example")
        write(f"{self.company}/.git/config", "[core]\n\tbare = false\n")

    def pack(self, dump=b"dump"):
        out = io.BytesIO()
        pack(io.BytesIO(dump), out, 5, "0.1.0", self.data, self.company, self.notes.append)
        return out.getvalue()

    def names(self, backup):
        with tarfile.open(fileobj=io.BytesIO(backup)) as tar:
            return tar.getnames()

    def text(self, backup, name):
        with tarfile.open(fileobj=io.BytesIO(backup)) as tar:
            return tar.extractfile(name).read()

    def test_a_backup_is_accepted_and_has_the_data(self):
        backup = self.pack()
        self.assertEqual(check(io.BytesIO(backup), 5, "0.1.0")["madison"], "0.1.0")
        self.assertEqual(self.text(backup, "database.dump"), b"dump")
        self.assertEqual(self.text(backup, f"data/{STORE}/agentd.db"), b"chats")
        self.assertIn("company/.git/config", self.names(backup))
        self.assertIn("data/claude/.claude/projects/chat/one.jsonl", self.names(backup))

    def test_the_images_of_chats_are_in_the_backup_and_restore_with_it(self):
        write(f"{self.data}/{STORE}/chat-images/{'a' * 24}/{'b' * 24}-0.png", "png bytes")
        backup = self.pack()
        self.assertEqual(self.text(backup, f"data/{STORE}/chat-images/{'a' * 24}/{'b' * 24}-0.png"), b"png bytes")
        # `check` reads all of it and refuses a path that a backup never has: this one is allowed.
        check(io.BytesIO(backup), 5, "0.1.0")

    def test_only_the_allowed_paths_of_the_volume(self):
        write(f"{self.data}/{STORE}/google-profile/Cookies")
        write(f"{self.data}/claude/.claude.json")
        write(f"{self.data}/claude/.claude/.credentials.json")
        write(f"{self.data}/agent/notes")
        names = [name for name in self.names(self.pack()) if name.startswith("data/")]
        self.assertTrue(all(any(name.startswith(f"data/{path}") for path in ALLOWED) for name in names), names)

    def test_files_that_hold_keys_are_left_out_and_named(self):
        for path in (".env", "sub/.env.local", ".netrc", ".envrc", ".git/credentials", "knowledge/.credentials.json"):
            write(f"{self.company}/{path}", "secret")
        write(f"{self.company}/.env.example")
        write(f"{self.company}/.env.sample")
        names = self.names(self.pack())
        self.assertEqual(len(self.notes), 7, self.notes)
        self.assertEqual(self.notes[-1], NOT_BROUGHT_BACK)
        self.assertFalse([name for name in names if name.endswith((".env", ".env.local", ".envrc", ".netrc", "credentials", ".credentials.json"))])
        self.assertIn("company/.env.example", names)
        self.assertIn("company/.env.sample", names)

    def test_a_second_name_of_a_file_is_a_file(self):
        write(f"{self.company}/.env", "secret")
        os.link(f"{self.company}/madison.yaml", f"{self.company}/second.yaml")
        backup = self.pack()
        self.assertEqual(self.text(backup, "company/madison.yaml"), self.text(backup, "company/second.yaml"))
        check(io.BytesIO(backup), 5, "0.1.0")

    def test_the_git_config_has_no_login(self):
        write(f"{self.company}/.git/config", f'[remote "origin"]\n\turl = https://{LOGIN}@example.com/a.git\n')
        write(f"{self.company}/.git/refs/heads/config", "a branch")
        backup = self.pack()
        self.assertEqual(self.text(backup, "company/.git/config"), b'[remote "origin"]\n\turl = https://example.com/a.git\n')
        self.assertEqual(self.text(backup, "company/.git/refs/heads/config"), b"a branch")
        self.assertEqual(len(self.notes), 1)

    def test_the_git_log_has_no_login(self):
        write(f"{self.company}/.git/logs/refs/heads/main", f"0 1 Me <me@example.com> 1 +0000\tpull https://{LOGIN}@example.com/a.git: Fast-forward\n")
        self.assertEqual(self.text(self.pack(), "company/.git/logs/refs/heads/main"), b"0 1 Me <me@example.com> 1 +0000\tpull https://example.com/a.git: Fast-forward\n")

    def test_git_settings(self):
        for before, after in (
            ('[http "https://example.com/"]\n\textraheader = AUTHORIZATION: basic abc\n\tproxy = http://a:b@proxy\n', '[http "https://example.com/"]\n\tproxy = http://proxy\n'),
            ("[a]\n\ttoken = one \\\n  two\n\tb = c\n", "[a]\n\tb = c\n"),
            ("[a] token = one\n", "[a]\n"),
            ('[a]\n\tapiKey = one\n\tapi-key = two\n[url "ftp://a:b@example.com/"]\n\tinsteadOf = c:\n', '[a]\n[url "ftp://example.com/"]\n\tinsteadOf = c:\n'),
            ('[credential]\n\thelper = "!f() { echo password=abc; }; f"\n\thelper = store\n', "[credential]\n\thelper = store\n"),
            ("[core]\n\tsshCommand = sshpass -p abc ssh\n\tsshCommand = ssh -i key\n", "[core]\n\tsshCommand = ssh -i key\n"),
            ("[http]\n\tproxy = a:b@proxy:80\n", "[http]\n\tproxy = proxy:80\n"),
            ("[core]\n\taskPass = /bin/ask\n\thooksPath = x\n", "[core]\n\taskPass = /bin/ask\n\thooksPath = x\n"),
            ('[remote "o"]\n\turl = ssh://git@example.com/a\n\turl = git@example.com:a\n', '[remote "o"]\n\turl = ssh://git@example.com/a\n\turl = git@example.com:a\n'),
        ):
            self.assertEqual(clean_git_config(before.encode()).decode(), after)

    def test_odd_files_of_the_agent_do_not_stop_a_backup_or_its_restore(self):
        chat = f"{self.data}/work/chats/one"
        os.mkfifo(f"{chat}/pipe")
        os.symlink("/etc/passwd", f"{chat}/link")
        os.symlink("/data/service", f"{chat}/folder")
        write(f"{chat}/{'long' * 50}/new\nline é")
        write(os.fsdecode(f"{chat}/".encode() + b"not-utf8-\xff"))
        write(f"{chat}/program")
        os.chmod(f"{chat}/program", 0o6755)
        os.chmod(chat, 0o7775)
        backup = self.pack()
        check(io.BytesIO(backup), 5, "0.1.0")
        with tempfile.TemporaryDirectory() as out:
            # As scripts/restore does it.
            subprocess.run(["tar", "-xzpf", "-", "-C", out, "--strip-components=1", "data"], input=backup, check=True)
            restored = f"{out}/work/chats/one"
            self.assertEqual(sorted(os.listdir(restored)), sorted(set(os.listdir(chat)) - {"pipe"}))
            self.assertEqual(os.readlink(f"{restored}/folder"), "/data/service")
            self.assertEqual(os.stat(f"{restored}/program").st_mode & 0o7777, 0o755)
            dump = subprocess.run(["tar", "-xzOf", "-", "database.dump"], input=backup, check=True, capture_output=True).stdout
            self.assertEqual(dump, b"dump")

    def test_huge_files_and_long_paths_of_a_chat_are_left_out(self):
        chat = f"{self.data}/work/chats/one"
        write(f"{chat}/huge")
        os.truncate(f"{chat}/huge", 1 << 40)
        here = os.getcwd()
        self.addCleanup(os.chdir, here)
        os.chdir(chat)
        for _ in range(25):
            os.mkdir("d" * 200)
            os.chdir("d" * 200)
        os.chdir(here)
        backup = self.pack()
        check(io.BytesIO(backup), 5, "0.1.0")
        self.assertEqual(len(self.notes), 3, self.notes)
        self.assertNotIn("data/work/chats/one/huge", self.names(backup))

    def test_git_files_of_an_odd_size_are_left_out_and_named(self):
        git = "data/work/chats/one/.git"
        huge(f"{self.data}/work/chats/one/.git/config", 11 << 20)
        huge(f"{self.data}/work/chats/one/.git/logs/HEAD", 101 << 20)
        backup = self.pack()
        check(io.BytesIO(backup), 5, "0.1.0")
        self.assertEqual(
            self.notes,
            [
                f"Not in the backup, these git settings are larger than 10 MB: {git}/config",
                f"Not in the backup, this git log is larger than 100 MB: {git}/logs/HEAD",
                NOT_BROUGHT_BACK,
            ],
        )
        self.assertFalse({f"{git}/config", f"{git}/logs/HEAD"} & set(self.names(backup)))

    def test_the_git_log_of_an_old_folder_is_whole(self):
        line = "0 1 Me <me@example.com> 1 +0000\tcommit: a change with a long enough text to be a usual one\n"
        log = line * ((12 << 20) // len(line))
        write(f"{self.company}/.git/logs/HEAD", log)
        self.assertEqual(self.text(self.pack(), "company/.git/logs/HEAD"), log.encode())
        self.assertEqual(self.notes, [])

    def test_any_text_in_a_git_file_is_read_in_one_pass(self):
        for text in ("socks" * 60_000, "proxy=" * 60_000, "http://" * 60_000, "proxy=xproxy" * 30_000):
            write(f"{self.company}/.git/logs/HEAD", text)
            write(f"{self.company}/.git/config", text)
            start = time.monotonic()
            self.pack()
            self.assertLess(time.monotonic() - start, 5, text[:12])

    def test_one_long_word_in_a_git_file_needs_no_more_memory_than_a_few_copies_of_it(self):
        # A process of its own, which ends when it takes more than 300 MB.
        program = (
            "import resource, sys; sys.path.insert(0, sys.argv[1]); import backup_files; "
            "resource.setrlimit(resource.RLIMIT_AS, (300 << 20, 300 << 20)); "
            "text = sys.argv[2].encode() + b'w' * (20 << 20); "
            "assert backup_files.URL_LOGIN.sub(rb'\\1', text) == text; assert backup_files.clean_git_config(text) == text"
        )
        for start in ("socks", "proxy=", "http://"):
            ran = subprocess.run([sys.executable, "-B", "-c", program, os.path.dirname(os.path.abspath(__file__)), start], capture_output=True, text=True)
            self.assertEqual(ran.returncode, 0, f"{start}: {ran.stderr[-300:]}")

    def test_a_backup_that_is_too_large_stops_and_says_the_way_on(self):
        for chat, files in (("big", 90), ("other", 20)):
            for number in range(files):
                huge(f"{self.data}/work/chats/{chat}/{number}", 1 << 30)
        huge(f"{self.company}/films/one", 5 << 30)
        with self.assertRaises(Refused) as stopped:
            self.pack()
        self.assertEqual(
            str(stopped.exception),
            "the files of Madison are 115 GB, and a backup takes up to 100 GB. The largest folders: data/work/chats/big (90 GB), "
            "data/work/chats/other (20 GB), company/films (5 GB). To take all of it, put a higher number in front of the same "
            "command: MADISON_BACKUP_MAX_GB=200 scripts/backup. This works in front of an update too",
        )
        refuse_too_large(self.data, self.company, 200)
        # The number in the text is always enough for the backup that stopped.
        for most in (100, 110, 114):
            with self.assertRaises(Refused) as again:
                refuse_too_large(self.data, self.company, most)
            refuse_too_large(self.data, self.company, int(re.search(r"MAX_GB=(\d+)", str(again.exception))[1]))
        # A file that is left out does not count.
        huge(f"{self.data}/work/chats/other/left-out", 1 << 40)
        refuse_too_large(self.data, self.company, 200)

    def test_no_backup_without_data(self):
        with self.assertRaisesRegex(Refused, "no data"):
            self.pack(dump=b"")
        os.remove(f"{self.data}/{STORE}/agentd.db")
        with self.assertRaisesRegex(Refused, "Start Madison once"):
            self.pack()

    def test_a_damaged_file_is_refused(self):
        backup = self.pack(dump=os.urandom(50_000))
        changed = bytearray(backup)
        changed[len(backup) // 2] ^= 1
        wrong_end = bytearray(backup)
        wrong_end[-6] ^= 1
        for bad in (b"", b"text", backup[:-4], backup[: len(backup) // 2], bytes(changed), bytes(wrong_end), gzip.compress(b"text"), archive(manifest="[]"), archive(manifest="{}")):
            with self.assertRaises(Refused):
                check(io.BytesIO(bad), 5, "0.1.0")

    def test_a_newer_backup_is_refused_and_an_older_one_is_not(self):
        backup = self.pack()
        check(io.BytesIO(backup), 6, "0.10.0")
        with self.assertRaisesRegex(Refused, "newer"):
            check(io.BytesIO(backup), 4, "0.1.0")
        with self.assertRaisesRegex(Refused, "newer"):
            check(io.BytesIO(backup), 5, "0.0.9")
        with self.assertRaisesRegex(Refused, "format"):
            check(io.BytesIO(archive(manifest='{"format": 2}')), 5, "0.1.0")

    def test_paths_that_a_backup_never_has_are_refused(self):
        check(io.BytesIO(archive("company/a")), 5, "0.1.0")
        program = tarfile.TarInfo("company/program")
        program.mode = 0o4755
        chats = "data/work/chats"
        for members in (
            ["/etc/x"], ["company/../x"], ["data/claude/.claude/.credentials.json"], ["data/work/other"], ["other"], ["company/a", "company/a"],
            [link(f"{chats}/a", "/data/service"), f"{chats}/a/x"], [link("company/a", "/etc/passwd", tarfile.LNKTYPE)], [link("company/a", "", tarfile.FIFOTYPE)], [program],
        ):
            with self.assertRaisesRegex(Refused, "never has"):
                check(io.BytesIO(archive(*members)), 5, "0.1.0")


if __name__ == "__main__":
    unittest.main()
