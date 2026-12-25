#!/bin/zsh
# Private FASHN test for Apple Silicon. The first run installs the missing packages.
set -euo pipefail
umask 077
cd "${0:A:h}"
export PYTHONNOUSERSITE=1 PYTHONUNBUFFERED=1
unset PYTHONHOME PYTHONPATH
if [[ ! -x .venv/bin/python ]]; then
    for py in python3.12 "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3.12" /opt/homebrew/bin/python3.11 python3.11; do
        if "$py" -c 'import sys; assert sys.version_info[:2] in ((3,11),(3,12))' 2>/dev/null; then
            "$py" -m venv .venv
            break
        fi
    done
fi
if [[ ! -x .venv/bin/python ]]; then
    echo "Install Python 3.12 for Apple Silicon, then run this command again." >&2
    exit 1
fi
mkdir -p .cache results logs
export HF_HOME="$PWD/.cache/huggingface" HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_IMPLICIT_TOKEN=1
export HF_HUB_DOWNLOAD_TIMEOUT=120 PIP_DISABLE_PIP_VERSION_CHECK=1
export MPLCONFIGDIR="$PWD/.cache/matplotlib" PIP_CACHE_DIR="$PWD/.cache/pip"
export VTON_ATTN_CHUNK="${VTON_ATTN_CHUNK:-512}"
export PYTHONPATH="$PWD/inference/fashn-vton-1.5/src"
.venv/bin/python -u phase1.py "$@" 2>&1 | /usr/bin/tee "logs/run-$(date +%Y%m%d-%H%M%S)-$$.log"
