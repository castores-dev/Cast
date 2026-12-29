"""pytest plugin: one big test run at a time on this machine.

The coordinator loads it into every agent's pytest (PYTEST_PLUGINS, see src/test-queue.ts), so the
agents need no special command. Several agents running the complete suite at once against the one
throwaway database made each run 4-5 times slower than running them one after the other.

- A *big* run waits until no other checkout has one going. Small runs never wait.
- Runs from the same checkout go together: the suite is usually started as several parallel parts.
- Every run holds an OS lock on its own ticket file, so a killed run frees its place by itself.
- The queue may never stop the tests: anything unexpected means "run now, without queueing".
"""

from __future__ import annotations

import json
import os
import time
from contextlib import contextmanager
from pathlib import Path

import pytest

try:
    import fcntl
except ImportError:  # Windows: no queue
    fcntl = None

BIG_FILES = 20  # a run over this many test files is big…
BIG_DIR_FILES = 5  # …and so is a whole directory with this many
JOIN_SECONDS = 90  # parts of the same suite may join this long after the first one started
STALE_SECONDS = 15 * 60  # a run going on for longer is taken for stuck and no longer waited for
SILENT_SECONDS = 30  # a waiting run that stopped polling has lost its place
POLL_SECONDS = 1.0
REMIND_SECONDS = 60


class Ticket:
    """This run's place in the queue: a locked JSON file in ``folder``."""

    def __init__(self, folder: Path, group: str, arrived: float):
        folder.mkdir(parents=True, exist_ok=True)
        self.folder = folder
        self.path = folder / f"{os.getpid()}-{time.time_ns()}.ticket"
        self.info = {"group": group, "arrived": arrived, "started": None, "turn": None}
        with self._mutex():
            self.file = open(self.path, "w")  # noqa: SIM115 - held open: closing it frees the lock
            fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self._save()

    @contextmanager
    def _mutex(self):
        with open(self.folder / "mutex", "w") as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            yield

    def _save(self) -> None:
        self.file.seek(0)
        self.file.truncate()
        json.dump(self.info, self.file)
        self.file.flush()

    def _others(self) -> list[dict]:
        """The tickets of the other live runs; those of dead ones are removed."""
        found = []
        for path in self.folder.glob("*.ticket"):
            if path == self.path:
                continue
            with open(path) as f:
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    found.append({**json.load(f), "seen": os.fstat(f.fileno()).st_mtime})
                else:
                    path.unlink()
        return found

    def try_start(self) -> dict | None:
        """Start if it is our turn, else return the ticket we are waiting for."""
        with self._mutex():
            now = time.time()
            os.utime(self.path)
            others = self._others()
            running = [t for t in others if t["started"] and now - t["started"] < STALE_SECONDS]
            waiting = [t for t in others if not t["started"] and now - t["seen"] < SILENT_SECONDS]
            mine = self.info["group"]
            strangers = [t for t in waiting if t["group"] != mine]
            turn = now
            if running:
                own = [t for t in running if t["group"] == mine]
                if not own:
                    return running[0]
                turn = min(t["turn"] for t in own)
                if strangers and now - turn >= JOIN_SECONDS:
                    return strangers[0]  # the others have waited long enough: next turn
            else:
                ours = min(t["arrived"] for t in [self.info, *waiting] if t["group"] == mine)
                ahead = [t for t in strangers if t["arrived"] < ours]
                if ahead:
                    return min(ahead, key=lambda t: t["arrived"])
            self.info.update(started=now, turn=turn)
            self._save()
            return None

    def leave(self) -> None:
        with self._mutex():  # so that nobody is reading the ticket while it goes away
            self.path.unlink(missing_ok=True)
            self.file.close()


def is_big(session: pytest.Session) -> bool:
    config = session.config
    if config.option.collectonly:
        return False
    if session.testsfailed and not config.option.continue_on_collection_errors:
        return False  # pytest is about to stop
    files = len({item.nodeid.split("::")[0] for item in session.items})
    if files >= BIG_FILES:
        return True
    where = Path(config.invocation_params.dir)
    return files >= BIG_DIR_FILES and any((where / arg).is_dir() for arg in config.args)


def pytest_configure(config: pytest.Config) -> None:
    config._nc_arrived = time.time()
    config._nc_waited = 0.0


def _say(config: pytest.Config, text: str) -> None:
    reporter = config.pluginmanager.get_plugin("terminalreporter")
    if reporter:
        reporter.ensure_newline()
        reporter.write(f"[测试排队] {text}\n", flush=True)


def _queue(config: pytest.Config, folder: str) -> Ticket:
    """Wait for our turn and return the ticket that holds it."""
    ticket = Ticket(Path(folder), str(config.rootpath), config._nc_arrived)
    since = time.time()
    told = None
    try:
        while (ahead := ticket.try_start()) is not None:
            if told is None:
                told = time.time()
                _say(
                    config,
                    f"{Path(ahead['group']).name} 的整套测试排在前面，跑完后这里自动开始。"
                    "不用重发，也不用另外写等待命令；等待期间不要改文件。",
                )
            elif time.time() - told >= REMIND_SECONDS:
                told = time.time()
                _say(config, f"还在等 {Path(ahead['group']).name}，已等 {told - since:.0f} 秒。")
            time.sleep(POLL_SECONDS)
    except BaseException:
        ticket.leave()
        raise
    if told is not None:
        config._nc_waited = time.time() - since
        _say(config, f"等了 {config._nc_waited:.0f} 秒，现在开始跑。")
    return ticket


@pytest.hookimpl(hookwrapper=True, tryfirst=True)
def pytest_runtestloop(session: pytest.Session):
    ticket = None
    folder = os.environ.get("NC_TEST_QUEUE_DIR")
    try:
        if fcntl and folder and is_big(session):
            ticket = _queue(session.config, folder)
    except Exception as e:
        _say(session.config, f"排队没有用上（{type(e).__name__}: {e}），直接开始跑。")
    yield
    if ticket:
        ticket.leave()


def pytest_terminal_summary(config: pytest.Config) -> None:
    if config._nc_waited:
        _say(config, f"总用时里有 {config._nc_waited:.0f} 秒是在排队。")
