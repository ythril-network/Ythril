# Ythril NLP sidecar (F-31) — candidate mentions for the conversation extractor, via spaCy's transformer
# pipeline. Bundled like the other models (`DOC_NLP_REPLICAS=0` leaves it out); PyTorch + RoBERTa, ~3 GB.
# Hardened like doc-render: non-root, internal network only, no egress. The model is installed at BUILD time
# (a pinned wheel), so the running container never downloads anything. Licenses: LICENSES.md.
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin nlp

WORKDIR /app

# CPU-only PyTorch first, from its own index, so the CUDA build (several GB) is never pulled in. Its version stands in
# requirements.txt like the others: the weekly search for security holes reads that file.
COPY requirements.txt .
RUN grep '^torch==' requirements.txt > /tmp/torch.txt \
 && pip install --no-cache-dir -r /tmp/torch.txt --index-url https://download.pytorch.org/whl/cpu
RUN pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir \
    https://github.com/explosion/spacy-models/releases/download/en_core_web_trf-3.8.0/en_core_web_trf-3.8.0-py3-none-any.whl

COPY app.py .

# Transformers looks for a writable cache even when everything it needs is installed; the rootfs is read-only.
ENV HF_HOME=/tmp/hf HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1

USER nlp
EXPOSE 8102

# One worker: inference is CPU-bound and the process holds ~0.8 GB (~2.7 GB while it loads); scale with replicas.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8102", "--workers", "1"]
