#!/bin/zsh
set -euo pipefail
umask 077
cd "${0:A:h}"
if [[ ! -x .venv/bin/python || ! -f .venv/.installed-deps ]]; then
  echo 'Run zsh phase1.command first to install the model in this project.'
  exit 1
fi
unset PYTHONHOME PYTHONPATH
export PYTHONNOUSERSITE=1 PYTHONUNBUFFERED=1 PYTHONPATH="$PWD/inference/fashn-vton-1.5/src"
export HF_HOME="$PWD/.cache/huggingface" HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1
export MPLCONFIGDIR="$PWD/.cache/matplotlib" VTON_ATTN_CHUNK="${VTON_ATTN_CHUNK:-512}"
mkdir -p logs .cache
exec .venv/bin/python -u local_model.py "$@"
