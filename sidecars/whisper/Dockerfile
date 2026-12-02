# Ythril speech-to-text sidecar: faster-whisper-server, changed only so it can run non-root, on a read-only root,
# offline (bundle-396, Q-1033). The upstream image keeps its app and virtualenv under /root (mode 700) and starts
# through `uv run`, which rewrites the virtualenv on every start, so it could only run as root on a writable root.
# Measured 2026-12-02: with /root traversable and uvicorn started from the virtualenv directly, it runs as uid 65532
# with a read-only root and serves transcriptions offline from a model cache filled beforehand.
#
# No model is baked in: the `whisper-models` one-shot service in docker-compose.yml downloads the models into the
# cache volume, and the runtime reads them read-only with HF_HUB_OFFLINE=1. Upstream licence: MIT (see LICENSES.md).
# Base image digest-pinned, as the compose file pinned it before.
FROM fedirz/faster-whisper-server:latest-cpu@sha256:760e5e43d427dc6cfbbc4731934b908b7de9c7e6d5309c6a1f0c8c923a5b6030

USER root
# /root is mode 700 upstream; the app and its virtualenv live under it. /cache is the model cache's mount point: a
# fresh named volume takes its owner from this directory, so the non-root pull job can write it.
RUN chmod 755 /root && mkdir -p /cache && chown 65532:65532 /cache

# HOME on the tmpfs (nothing else may write); the Hugging Face cache on the volume; the Gradio demo UI off, because it
# writes a `flagged` folder into the working directory and Ythril calls only the transcription API.
ENV HOME=/tmp \
    HF_HOME=/cache/huggingface \
    ENABLE_UI=false \
    PATH=/root/faster-whisper-server/.venv/bin:$PATH

WORKDIR /root/faster-whisper-server
USER 65532:65532
EXPOSE 8000
ENTRYPOINT []
# The virtualenv's uvicorn, never `uv run`: uv rewrites the virtualenv on start, which a read-only root refuses.
CMD ["uvicorn", "--factory", "faster_whisper_server.main:create_app"]
