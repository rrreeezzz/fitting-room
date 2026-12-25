"""Private FASHN trial for Apple Silicon. Use phase1.command to start."""
import argparse
import ctypes
import fcntl
import hashlib
from functools import partial
import importlib.util
import io
import json
import os
from pathlib import Path
import platform
import re
import resource
import subprocess
import sys
import threading
import time
from datetime import datetime

ROOT = Path(__file__).resolve().parent
SERVER = ROOT / "inference/mac-tryon/vton-server"
SAMPLES = SERVER.parent / "extension/dev/samples"
WEIGHTS = ROOT / "weights"
SPECS = (("shirt", "tops"), ("kurti", "tops"), ("dress", "one-pieces"))
PYTHON = sys.executable
GIB = 1024**3


def metadata():
    items = {}
    for line in (ROOT / "weights.sha256").read_text().splitlines():
        digest, name = line.split()
        items[name] = digest
    return items


def verify_files(allow_missing=False):
    for name, digest in metadata().items():
        target = WEIGHTS / name
        if not target.is_file() and allow_missing:
            print("Pending download:", name)
            continue
        with target.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                raise RuntimeError(f"Checksum mismatch for {name}. Set the file aside and retry.")
        print("Verified", name)


def metal_available():
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        return False
    lib = ctypes.CDLL("/System/Library/Frameworks/Metal.framework/Metal")
    lib.MTLCreateSystemDefaultDevice.restype = ctypes.c_void_p
    return bool(lib.MTLCreateSystemDefaultDevice())


def checks():
    print(platform.machine(), "• macOS", platform.mac_ver()[0], "• Python", platform.python_version())
    if not (SERVER / "runner.py").is_file() or not (ROOT / "inference/fashn-vton-1.5/src/fashn_vton/pipeline.py").is_file():
        raise RuntimeError("Missing source folders. Extract the complete project first.")
    for stem in ["model", *(name for name, _ in SPECS)]:
        data = (SAMPLES / (stem + ".jpg")).read_bytes()
        if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
            raise ValueError(f"Invalid sample {stem}")
    print("Found sample person and three garments.")
    print("Metal device visible:", metal_available())
    print("PyTorch installed:", importlib.util.find_spec("torch") is not None)


def prepare():
    if not metal_available():
        raise RuntimeError("No Apple GPU visible. Run phase1.command in Terminal on your Apple Silicon Mac.")
    if sys.prefix == sys.base_prefix:
        raise RuntimeError("Use phase1.command to work inside the project environment.")
    req = ROOT / "requirements-mac.txt"
    marker = Path(sys.prefix) / ".installed-deps"
    version = hashlib.sha256(req.read_bytes()).hexdigest()
    if not marker.exists() or marker.read_text() != version:
        print("Installing Mac dependencies in the private environment…")
        subprocess.run([PYTHON, "-m", "pip", "install", "--prefer-binary", "--timeout", "120",
                        "--index-url", "https://pypi.org/simple", "-r", str(req)], check=True)
        subprocess.run([PYTHON, "-m", "pip", "check"], check=True)
        with (ROOT / "logs/installed-packages.txt").open("w") as lockfile:
            subprocess.run([PYTHON, "-m", "pip", "freeze"], stdout=lockfile, check=True)
        marker.write_text(version)
    import torch
    if not torch.backends.mps.is_available():
        raise RuntimeError("PyTorch cannot access Metal. Check your native arm64 Python and macOS version.")
    print("PyTorch", torch.__version__, "• Apple GPU ready")
    # Keep any downloads separate from the timed benchmark.
    from huggingface_hub import hf_hub_download
    for name in metadata():
        p = WEIGHTS / name
        if not p.is_file():
            repo = {"dwpose": "fashn-ai/DWPose", "parser": "fashn-ai/fashn-human-parser",
                    ".": "fashn-ai/fashn-vton-1.5"}[str(Path(name).parent)]
            p.parent.mkdir(parents=True, exist_ok=True)
            hf_hub_download(repo_id=repo, filename=p.name, local_dir=str(p.parent),
                            revision="1f80c34dbab321c5730dda5c3fea279fd3e97498" if name.startswith("parser/") else "main")
    verify_files()
    print("All local weights ready.")


def swapouts():
    try:
        raw = subprocess.check_output(["/usr/bin/vm_stat"], text=True, timeout=4)
        return int(re.search(r"Swapouts:\s+(\d+)", raw)[1]) * int(re.search(r"page size of (\d+)", raw)[1])
    except (OSError, subprocess.SubprocessError, TypeError):
        return None


def render(pairs, out):
    import torch
    from PIL import Image
    sys.path.insert(0, str(SERVER))
    from jobs import Job
    from runner import FashnRunner
    if not torch.backends.mps.is_available():
        raise RuntimeError("Metal acceleration unavailable.")
    out.mkdir(parents=True, exist_ok=False)
    initial_swap = swapouts()
    start = time.monotonic()
    report = dict(device="mps", dtype="float16", steps=10, guidance=1.0, seed=42,
                  torch=torch.__version__, attention_chunk=int(os.environ["VTON_ATTN_CHUNK"]),
                  renders=[], status="loading")
    peak = 0
    done = threading.Event()
    job = None

    def monitor():
        nonlocal peak
        tick = 0
        while not done.wait(1):
            peak = max(peak, torch.mps.driver_allocated_memory())
            tick += 1
            if tick % 15 == 0:
                state = "Loading" if job is None else f"{job.id} • step {job.step}/{job.steps}"
                print(f"{state} • {tick}s elapsed • peak Metal memory {peak/GIB:.2f} GiB")

    def record():
        current = swapouts()
        report["system_swap_out_mib"] = None if initial_swap is None or current is None else round((current-initial_swap)/2**20, 1)
        report["peak_metal_gib_sampled"] = round(peak/GIB, 2)
        report["peak_process_rss_gib"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/GIB, 2)
        temp = out / "metrics.tmp"
        temp.write_text(json.dumps(report, indent=2) + "\n")
        temp.replace(out / "metrics.json")

    thread = threading.Thread(target=monitor, daemon=True)
    thread.start()
    try:
        record()
        # Keep the parser on the same local-only path as the other three models.
        from fashn_vton import pipeline
        from fashn_human_parser import FashnHumanParser
        pipeline.FashnHumanParser = partial(FashnHumanParser, model_id=str(WEIGHTS / "parser"))
        runner = FashnRunner(str(WEIGHTS), device="mps", dtype="float16", guidance=1.0)
        torch.mps.synchronize()
        if runner.device != "mps" or runner.dtype != "float16" or next(runner.pipe.tryon_model.parameters()).device.type != "mps":
            raise RuntimeError("Unexpected model device or precision.")
        report.update(load_s=round(time.monotonic() - start, 2), status="rendering")
        print(f"Model loaded in {report['load_s']}s. Rendering on the Apple GPU…")
        for stem, category, person, garment in pairs:
            job = Job(id=stem, category=category, photo_type="auto", steps=10, seed=42,
                      person=person.read_bytes(), garment=garment.read_bytes(), created=time.time())
            begin = time.monotonic()
            data = runner.run(job)
            torch.mps.synchronize()
            elapsed = time.monotonic() - begin
            with Image.open(io.BytesIO(data)) as img:
                img.load()
                if (img.format != "JPEG" or min(img.size) < 128 or data in (job.person, job.garment)
                        or all(lo == hi for lo, hi in img.getextrema())):
                    raise RuntimeError("No usable new render produced.")
                size = list(img.size)
            filename = stem + ".jpg"
            (out / filename).write_bytes(data)
            report["renders"].append(dict(file=filename, category=category, size=size,
                seconds=round(elapsed, 2), under_5_minutes=elapsed < 300,
                model_seconds=round(job.timings["render"], 2)))
            record()
            print(f"{filename} • {elapsed:.1f}s • {out}")
        report["status"] = "rendered, visual review pending"
    except BaseException as exc:
        report["status"] = "interrupted" if isinstance(exc, KeyboardInterrupt) else "failed"
        report["error_type"] = type(exc).__name__
        raise
    finally:
        done.set()
        thread.join(timeout=3)
        record()
        print("Metrics:", out / "metrics.json")
    print(f"Peak process RSS {report['peak_process_rss_gib']} GiB • sampled Metal peak {report['peak_metal_gib_sampled']} GiB")
    print(f"System-wide swap out during this run: {report['system_swap_out_mib']} MiB")
    print("Compare the result with your inputs for identity, pattern, sleeves and silhouette.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify sources, samples and present weights without installing anything")
    mode.add_argument("--all", action="store_true", help="benchmark all three sample garments")
    mode.add_argument("--person", type=Path, help="local JPEG or PNG of one person")
    parser.add_argument("--garment", type=Path)
    parser.add_argument("--category", choices=("tops", "bottoms", "one-pieces"), default="tops")
    parser.add_argument("--offline", action="store_true", help="skip setup after a successful first run")
    args = parser.parse_args()
    if bool(args.person) != bool(args.garment):
        parser.error("Provide both --person and --garment.")
    if args.check:
        checks()
        verify_files(allow_missing=True)
        print("Offline inspection complete. No images generated.")
        return
    if args.person:
        if not all(p.is_file() for p in (args.person, args.garment)):
            parser.error("Choose existing local files. Use absolute paths.")
        pairs = [("personal", args.category, args.person, args.garment)]
    else:
        pairs = [(name, cat, SAMPLES/"model.jpg", SAMPLES/(name+".jpg"))
                 for name, cat in (SPECS if args.all else SPECS[:1])]
    lock = (ROOT / ".cache/phase1.lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("Another benchmark is running. Please wait until it finishes.") from None
    checks()
    if not metal_available():
        raise RuntimeError("No Apple GPU visible. Run phase1.command in Terminal on your Apple Silicon Mac.")
    if not args.offline:
        # Keep setup and parser download outside the measured process.
        subprocess.run([PYTHON, "-u", "-c", "from phase1 import prepare; prepare()"], check=True)
    else:
        verify_files()
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    out = ROOT / "results" / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    render(pairs, out)
    subprocess.run(["/usr/bin/open", str(out)], check=False)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit("Stopped. Re-run the same command to retry.")
    except (RuntimeError, ValueError, OSError, subprocess.CalledProcessError, ImportError) as exc:
        sys.exit(f"Phase 1 stopped: {exc}")
