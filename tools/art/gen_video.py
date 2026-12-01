"""文生视频工具（万相 wan3.0-video，百炼 MaaS 网关，异步任务）。

网关协议（实测 + 文档）：
  POST {IMAGE_BASE_URL 去掉 /compatible-mode/v1}/api/v1/services/aigc/video-generation/video-synthesis
       Header X-DashScope-async: enable（仅提交时需要；轮询 GET 不要带）
  input.media[]: first_frame / last_frame / reference_image / reference_audio，url 支持 data:base64
  parameters: resolution(480P/720P/1080P) ratio(16:9/adaptive/...) duration(2-30) prompt_extend
  GET {host}/api/v1/tasks/{task_id} 轮询，SUCCEEDED 后 output.video_url 下载。

用法：
  python3 gen_video.py gen --prompt "..." --out out.mp4 [--duration 10] [--resolution 1080P]
      [--first-frame a.png] [--last-frame b.png] [--ref img1.png --ref img2.png ...]
      [--audio voice.wav]
  python3 gen_video.py poll <task_id> [--out out.mp4]

- 读仓库根 .env 的 VIDEO_MODEL / IMAGE_BASE_URL / IMAGE_API_KEY；密钥只进请求头，不打印、不写盘。
- 每个产物旁写同名 .json，记录 prompt、参数、参考素材。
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
POLL_INTERVAL = 10
POLL_TIMEOUT = 3600  # 30s 视频可能更久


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


def request(env: dict, method: str, url: str, body: dict | None = None,
            async_mode: bool = False) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json",
               "Authorization": f"Bearer {env['IMAGE_API_KEY']}"}
    if async_mode:
        headers["X-DashScope-Async"] = "enable"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:800]
        raise RuntimeError(f"HTTP {e.code}: {detail}")


def data_url(path: Path) -> str:
    mime = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode()


def build_media(args) -> list[dict]:
    media = []
    if args.first_frame:
        media.append({"type": "first_frame", "url": data_url(Path(args.first_frame))})
    if args.last_frame:
        media.append({"type": "last_frame", "url": data_url(Path(args.last_frame))})
    for r in args.ref or []:
        media.append({"type": "reference_image", "url": data_url(Path(r))})
    if args.audio:
        for a in args.audio:
            media.append({"type": "reference_audio", "url": data_url(Path(a))})
    return media


def submit(env: dict, prompt: str, params: dict, media: list[dict]) -> str:
    url = api_host(env["IMAGE_BASE_URL"]) + "/api/v1/services/aigc/video-generation/video-synthesis"
    inp = {"prompt": prompt}
    if media:
        inp["media"] = media
    body = {"model": env["VIDEO_MODEL"], "input": inp, "parameters": params}
    resp = request(env, "POST", url, body, async_mode=True)
    out = resp.get("output", {})
    task_id = out.get("task_id")
    if not task_id:
        raise RuntimeError(f"提交失败: {json.dumps(resp, ensure_ascii=False)[:600]}")
    return task_id


def poll(env: dict, task_id: str) -> dict:
    url = api_host(env["IMAGE_BASE_URL"]) + f"/api/v1/tasks/{task_id}"
    deadline = time.time() + POLL_TIMEOUT
    while True:
        resp = request(env, "GET", url)
        out = resp.get("output", {})
        status = out.get("task_status", "")
        print(f"[poll] {task_id} status={status}", flush=True)
        if status == "SUCCEEDED":
            return out
        if status in ("FAILED", "CANCELED", "UNKNOWN"):
            raise RuntimeError(f"任务失败: {json.dumps(out, ensure_ascii=False)[:800]}")
        if time.time() > deadline:
            raise TimeoutError(f"轮询超时: {task_id}")
        time.sleep(POLL_INTERVAL)


def download(url: str, out: Path) -> None:
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=600) as resp:
        out.write_bytes(resp.read())


def save_meta(out: Path, meta: dict) -> None:
    out.with_suffix(out.suffix + ".json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def cmd_generate(args) -> int:
    env = load_env()
    if not env.get("IMAGE_BASE_URL") or not env.get("IMAGE_API_KEY") or not env.get("VIDEO_MODEL"):
        print("缺少 IMAGE_BASE_URL / IMAGE_API_KEY / VIDEO_MODEL", file=sys.stderr)
        return 2

    prompt = args.prompt
    if args.prompt_file:
        prompt = Path(args.prompt_file).read_text(encoding="utf-8").strip()

    params = {"duration": args.duration, "resolution": args.resolution,
              "prompt_extend": True}
    if args.ratio:
        params["ratio"] = args.ratio
    if args.seed:
        params["seed"] = args.seed
    if args.negative:
        params["negative_prompt"] = args.negative

    media = build_media(args)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    print(f"[gen] model={env['VIDEO_MODEL']} duration={args.duration}s res={args.resolution} "
          f"ratio={args.ratio or '-'} media={len(media)} seed={args.seed}")
    task_id = submit(env, prompt, params, media)
    print(f"[gen] task_id={task_id}")
    out_meta = poll(env, task_id)

    video_url = out_meta.get("video_url") or out_meta.get("results", {}).get("video_url")
    if not video_url:
        raise RuntimeError(f"响应中无 video_url: {json.dumps(out_meta, ensure_ascii=False)[:800]}")
    download(video_url, out)

    save_meta(out, {
        "tool": "tools/art/gen_video.py",
        "model": env["VIDEO_MODEL"],
        "duration": args.duration,
        "resolution": args.resolution,
        "ratio": args.ratio or None,
        "seed": args.seed,
        "prompt": prompt,
        "negative_prompt": args.negative or None,
        "media": [m["type"] for m in media],
        "task_id": task_id,
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
    })
    print(f"[gen] OK -> {out} ({out.stat().st_size} bytes)")
    return 0


def cmd_poll(args) -> int:
    env = load_env()
    out_meta = poll(env, args.task_id)
    if args.out:
        video_url = out_meta.get("video_url") or out_meta.get("results", {}).get("video_url")
        if not video_url:
            raise RuntimeError(f"响应中无 video_url: {json.dumps(out_meta, ensure_ascii=False)[:800]}")
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        download(video_url, out)
        print(f"[poll] OK -> {out} ({out.stat().st_size} bytes)")
    else:
        print(json.dumps(out_meta, ensure_ascii=False)[:2000])
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("gen", help="文生视频（异步）")
    g.add_argument("--prompt", default="")
    g.add_argument("--prompt-file", default="")
    g.add_argument("--out", required=True)
    g.add_argument("--duration", type=int, default=10)
    g.add_argument("--resolution", default="1080P", choices=["480P", "720P", "1080P"])
    g.add_argument("--ratio", default="", help="如 16:9；有首帧时建议 adaptive")
    g.add_argument("--first-frame", default="")
    g.add_argument("--last-frame", default="")
    g.add_argument("--ref", action="append", default=[], help="参考图，可多次")
    g.add_argument("--audio", action="append", default=[], help="参考音频，可多次")
    g.add_argument("--seed", type=int, default=0)
    g.add_argument("--negative", default="")
    g.set_defaults(fn=cmd_generate)

    p = sub.add_parser("poll", help="查询已有任务")
    p.add_argument("task_id")
    p.add_argument("--out", default="", help="成功后下载到该路径")
    p.set_defaults(fn=cmd_poll)

    args = ap.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
