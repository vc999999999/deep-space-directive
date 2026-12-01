#!/bin/zsh
cd -- "${0:A:h}" || exit 1
if curl -fsS --max-time 1 http://127.0.0.1:8767/health 2>/dev/null | grep -q '"eva-station"'; then
  open http://127.0.0.1:8767/
  exit
fi
runtime="./out/eva-runtime/bin/python"
[[ -x "$runtime" ]] || runtime=python3
exec "$runtime" tools/play_eva.py --open
