"""Install the on-device EVA models in the project's ignored output directory."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1] / "out" / "eva-models"
MODELS = {"crew-qwen3": "mlx-community/Qwen3-4B-Instruct-2507-4bit",
          "kokoro": "mlx-community/Kokoro-82M-bf16",
          "speech": "Systran/faster-whisper-base"}


def fetch(job):
    url, destination, size, digest = job
    def verified(path):
        if not path.is_file() or path.stat().st_size != size:
            return False
        h = sha256()
        with path.open("rb") as file:
            for block in iter(lambda: file.read(1024 * 1024), b""):
                h.update(block)
        return h.hexdigest() == digest
    if verified(destination):
        return
    tmp = destination.with_suffix(destination.suffix + ".part")
    subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
                    "--output", str(tmp), url], check=True)
    if not verified(tmp):
        raise RuntimeError(f"Invalid download: {destination.name}")
    tmp.replace(destination)


def main():
    jobs = []
    for folder, model in MODELS.items():
        target = ROOT / folder
        target.mkdir(parents=True, exist_ok=True)
        api = f"https://modelscope.cn/api/v1/models/{model}/repo/files?Revision=master&Recursive=true"
        with urlopen(api, timeout=30) as response:
            files = json.load(response)["Data"]["Files"]
        for entry in files:
            name = entry["Path"]
            if entry.get("Type") == "tree" or not entry["Size"] or name.startswith(".") or name in {"README.md", "configuration.json"}:
                continue
            if folder == "kokoro" and name not in {
                "config.json", "kokoro-v1_0.safetensors",
                "voices/zm_yunxi.safetensors", "voices/zf_xiaobei.safetensors",
            }:
                continue
            (target / name).parent.mkdir(parents=True, exist_ok=True)
            jobs.append((f"https://modelscope.cn/models/{model}/resolve/master/{name}",
                         target / name, entry["Size"], entry["Sha256"]))
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(fetch, jobs))
    print("EVA speech recognition, voices and crew models ready.")


if __name__ == "__main__":
    main()
