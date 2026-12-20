"""Start and prepare the local model without blocking the globe's startup."""

import asyncio
import hashlib
import json
import logging
import os
import shutil
import sys
import tarfile
import tempfile
from pathlib import Path

import httpx


# The assistant's code-writing model (PANOPTA_LOCAL_MODEL overrides). On 20 misspelled requests scored against
# the globe and the live data, qwen3:4b-instruct (2.5 GB) and qwen3:8b (5.2 GB) were right about equally often
# (16 to 18), and the 4B answered in half the time (median 2.3 s against 4.4 s on an Apple M5), so the 4B is the
# default. The 8B kept closer to the data it read; PANOPTA_LOCAL_MODEL=qwen3:8b selects it.
MODEL = "qwen3:4b-instruct"
URL = "http://127.0.0.1:11434"
_VERSION = "0.40.21"
_MAC_URL = f"https://github.com/ollama/ollama/releases/download/v{_VERSION}/ollama-darwin.tgz"
_MAC_SHA256 = "f6eb3742fafa6ed9bfe337ddcb8047a4fc369bb75f4eb4097761624e19c012ac"
_MAC_BYTES = 191122583

log = logging.getLogger(__name__)


class LocalAssistant:
    def __init__(self):
        self.enabled = os.getenv("PANOPTA_LOCAL_AI", "1").strip().lower() not in {"0", "false", "off"}
        self.model = os.getenv("PANOPTA_LOCAL_MODEL", MODEL).strip() or MODEL
        self.state = "idle" if self.enabled else "disabled"
        self.detail = ""
        self.progress = None
        self.task = None
        self.process = None
        self.http = httpx.AsyncClient(base_url=URL, trust_env=False, timeout=5)

    def status(self):
        return {"state": self.state, "model": self.model, "detail": self.detail, "progress": self.progress}

    async def check(self):
        """Whether a model that was ready still answers. One whose runtime has gone is not called ready."""
        if self.state == "ready" and not await self._available():
            self.state, self.detail = "idle", ""
            self.start()

    def start(self, *, retry=False):
        if not self.enabled or self.state == "ready" or (self.task and not self.task.done()):
            return
        if self.state == "error" and not retry:
            return
        self.state, self.detail, self.progress = "starting", "", None
        self.task = asyncio.create_task(self._prepare())

    async def _available(self):
        try:
            response = await self.http.get("/api/version", timeout=1)
            return response.is_success and isinstance(response.json().get("version"), str)
        except (httpx.HTTPError, ValueError, AttributeError):
            return False

    async def _prepare(self):
        try:
            if not await self._available():
                binary = shutil.which("ollama")
                if not binary:
                    if sys.platform != "darwin":
                        raise RuntimeError("Ollama is unavailable. Install the Ollama runtime or select a configured API provider.")
                    binary = await self._install_mac()
                self.state, self.progress = "starting", None
                env = {**os.environ, "OLLAMA_HOST": "127.0.0.1:11434", "OLLAMA_NO_CLOUD": "1",
                       "OLLAMA_MAX_LOADED_MODELS": "1", "OLLAMA_NUM_PARALLEL": "1", "OLLAMA_CONTEXT_LENGTH": "8192"}
                self.process = await asyncio.create_subprocess_exec(
                    str(binary), "serve", env=env, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                for _ in range(40):
                    if await self._available():
                        break
                    if self.process.returncode is not None:
                        raise RuntimeError("Ollama could not start. Check whether another app is using port 11434.")
                    await asyncio.sleep(0.25)
                else:
                    raise RuntimeError("Ollama took too long to start.")
            response = await self.http.get("/api/tags")
            response.raise_for_status()
            names = {row.get("name") for row in response.json().get("models", [])}
            if self.model not in names and f"{self.model}:latest" not in names:
                await self._pull()
            self.state, self.progress = "ready", None
        except RuntimeError as error:
            self.state, self.progress, self.detail = "error", None, str(error)
        except (httpx.HTTPError, OSError, ValueError, tarfile.TarError, AttributeError):
            self.state, self.progress, self.detail = "error", None, "Local AI setup could not finish. Check your connection and available disk space, then retry."

    async def _pull(self):
        self.state = "downloading"
        parts = {}
        timeout = httpx.Timeout(90, connect=5)
        async with self.http.stream("POST", "/api/pull", json={"model": self.model, "stream": True}, timeout=timeout) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line:
                    continue
                event = json.loads(line)
                if event.get("error"):
                    raise RuntimeError("Ollama could not download the model. Check your connection and disk space.")
                if event.get("total") and event.get("digest"):
                    parts[event["digest"]] = (event.get("completed", 0), event["total"])
                    total = sum(size for _, size in parts.values())
                    done = sum(min(size, got) for got, size in parts.values())
                    self.progress = min(99, round(done / total * 100))
                if event.get("status") == "success":
                    return
        raise RuntimeError("The model download ended early. Retry to resume it.")

    async def _install_mac(self):
        root = Path(os.getenv("PANOPTA_LOCAL_RUNTIME_DIR") or Path.home() / "Library" / "Caches" / "Panopta" / "ollama")
        target = root / _VERSION
        if (target / "ollama").is_file():
            return target / "ollama"
        root.mkdir(parents=True, exist_ok=True)
        self.state = "installing"
        with tempfile.TemporaryDirectory(dir=root) as temp:
            archive = Path(temp) / "ollama.tgz"
            digest = hashlib.sha256()
            size = 0
            async with httpx.AsyncClient(follow_redirects=True, timeout=45) as client:
                async with client.stream("GET", _MAC_URL) as response:
                    response.raise_for_status()
                    with archive.open("wb") as output:
                        async for chunk in response.aiter_bytes(1024 * 1024):
                            size += len(chunk)
                            if size > _MAC_BYTES:
                                raise RuntimeError("The Ollama download did not match the expected release.")
                            output.write(chunk)
                            digest.update(chunk)
                            self.progress = round(size / _MAC_BYTES * 100)
            if size != _MAC_BYTES or digest.hexdigest() != _MAC_SHA256:
                raise RuntimeError("The Ollama download did not match the expected release.")
            payload = Path(temp) / "runtime"
            await asyncio.to_thread(_extract_runtime, archive, payload)
            try:
                payload.rename(target)
            except OSError:
                if not (target / "ollama").is_file():
                    raise
        return target / "ollama"

    async def _ask(self, body):
        """One reply. The runtime now and then drops a request as it loads or unloads the model, and asking changes
        nothing, so a dropped one is asked again once. One that took too long is not: the person has waited already."""
        for last in (False, True):
            try:
                response = await self.http.post("/api/chat", json=body, timeout=40)
                response.raise_for_status()
                return response
            except httpx.HTTPError as error:
                status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else None
                log.warning("The local AI did not answer: %s%s", type(error).__name__, f" {status}" if status else "")
                if last or isinstance(error, (httpx.TimeoutException, httpx.ConnectError)) or (status and status < 500):
                    raise

    async def chat(self, body):
        try:
            response = await self._ask(body)
            data = response.json()
            if not isinstance(data.get("message"), dict):
                raise RuntimeError("Ollama returned no assistant response.")
            return data
        except (httpx.HTTPError, ValueError) as error:
            if not await self._available():
                self.state = "idle"
                self.start()
            raise RuntimeError("Local AI could not answer. Try again in a moment.") from error

    async def close(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if self.process and self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), timeout=4)
            except TimeoutError:
                self.process.kill()
                await self.process.wait()
        await self.http.aclose()


def _extract_runtime(archive, target):
    with tarfile.open(archive, "r:gz") as release:
        release.extractall(target, filter="data")
    binary = target / "ollama"
    if not binary.is_file():
        raise RuntimeError("The Ollama release did not contain the runtime.")
    binary.chmod(binary.stat().st_mode | 0o700)
