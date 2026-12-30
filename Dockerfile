# syntax=docker/dockerfile:1

FROM python:3.12-slim

# COLLECTION_PORT is intentionally not set: PaaS platforms inject PORT, and
# server.py uses COLLECTION_PORT first, then PORT, then 8787.
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    COLLECTION_HOST=0.0.0.0 \
    COLLECTION_DATA_DIR=/data \
    COLLECTION_CREDENTIALS_FILE=/data/ADMIN_CREDENTIALS.txt

WORKDIR /app

COPY server.py requirements.txt ./
COPY web ./web

RUN mkdir -p /data && python -m py_compile server.py

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import os, urllib.request; p = os.environ.get('COLLECTION_PORT') or os.environ.get('PORT') or '8787'; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % p, timeout=3)"]

CMD ["python", "server.py"]
