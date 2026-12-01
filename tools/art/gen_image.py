"""文生图 / 图像编辑工具（万相 wan2.7-image-pro，百炼 MaaS 网关）。

网关协议（实测）：
  POST {IMAGE_BASE_URL 去掉 /compatible-mode/v1}/api/v1/services/aigc/multimodal-generation/generation
  同步返回 output.choices[0].message.content[]，type=image 的项带图片 URL。
  图像编辑：content 里放 {"image": "data:image/...;base64,..."} + {"text": ...}。

用法：
  python3 gen_image.py gen --prompt "..." --out out.png [--size 1024*1024] [--seed 42]
  python3 gen_image.py gen --prompt-file p.txt --out out.png --ref base.png

- 读仓库根 .env 的 IMAGE_BASE_URL / IMAGE_API_KEY / IMAGE_MODEL；密钥只进请求头，
  不打印、不写盘。
- 每张图旁写同名 .json，记录 prompt、参数、种子、参考图。
"""
from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import sys
import time
import urllib.request
import urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / ".env"
REQUEST_TIMEOUT = 600

def load_env() -> dict:
    vals = {}
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        vals[k.strip()] = v.strip().strip('"').strip("'")
    return vals


def api_host(base: str) -> str:
    return base.split("/compatible-mode")[0].rstrip("/")


def gen_endpoint(env: dict) -> str:
    return api_host(env["IMAGE_BASE_URL"]) + "/api/v1/services/aigc/multimodal-generation/generation"


def load_image_data_url(path: Path) -> str:
    mime = mimetypes.guess_type(str(path))[0] or "image/png"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def submit(env: dict, prompt: str, params: dict, ref: Path | None) -> dict:
    content = []
    if ref is not None:
        content.append({"image": load_image_data_url(ref)})
    content.append({"text": prompt})
    body = {"model": env["IMAGE_MODEL"], "input": {"messages": [{"role": "user", "content": content}]},
            "parameters": params}
    req = urllib.request.Request(
        gen_endpoint(env), data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json",
                 "Authorization": f"Bearer {env['IMAGE_API_KEY']}"})
    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:800]
        raise RuntimeError(f"HTTP {e.code}: {detail}")


def extract_image_url(resp: dict) -> str:
    for choice in resp.get("output", {}).get("choices", []):
        for item in choice.get("message", {}).get("content", []):
            if item.get("type") == "image" and item.get("image"):
                return item["image"]
            if item.get("image_url"):
                return item["image_url"]
    raise RuntimeError(f"响应中无图片: {json.dumps(resp, ensure_ascii=False)[:600]}")


def download(url_or_data: str, out: Path) -> None:
    if url_or_data.startswith("data:"):
        _, b64 = url_or_data.split(",", 1)
        out.write_bytes(base64.b64decode(b64))
    else:
        req = urllib.request.Request(url_or_data)
        with urllib.request.urlopen(req, timeout=300) as resp:
            out.write_bytes(resp.read())


def write_sidecar(out: Path, meta: dict) -> Path:
    side = out.with_suffix(out.suffix + ".json")
    side.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return side


def cmd_generate(args) -> int:
    env = load_env()
    if not env.get("IMAGE_BASE_URL") or not env.get("IMAGE_API_KEY") or not env.get("IMAGE_MODEL"):
        print("缺少 IMAGE_BASE_URL / IMAGE_API_KEY / IMAGE_MODEL", file=sys.stderr)
        return 2

    prompt = args.prompt
    if args.prompt_file:
        prompt = Path(args.prompt_file).read_text(encoding="utf-8").strip()
    params = {"size": args.size, "n": 1}
    if args.seed:
        params["seed"] = args.seed
    if args.negative:
        params["negative_prompt"] = args.negative

    ref = Path(args.ref) if args.ref else None
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    print(f"[gen] model={env['IMAGE_MODEL']} size={args.size} seed={args.seed} "
          f"ref={ref.name if ref else '-'}")
    resp = submit(env, prompt, params, ref)
    url = extract_image_url(resp)
    download(url, out)

    meta = {
        "tool": "tools/art/gen_image.py",
        "model": env["IMAGE_MODEL"],
        "size": args.size,
        "seed": args.seed,
        "prompt": prompt,
        "negative_prompt": args.negative or None,
        "reference": ref.name if ref else None,
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    write_sidecar(out, meta)
    print(f"[gen] OK -> {out} ({out.stat().st_size} bytes)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("gen", help="文生图/图像编辑")
    g.add_argument("--prompt", default="")
    g.add_argument("--prompt-file", default="")
    g.add_argument("--out", required=True)
    g.add_argument("--size", default="1024*1024", help="如 1024*1024 / 1280*720")
    g.add_argument("--seed", type=int, default=0, help="0=不指定")
    g.add_argument("--ref", default="", help="参考图路径（图像编辑）")
    g.add_argument("--negative", default="")
    g.set_defaults(fn=cmd_generate)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
