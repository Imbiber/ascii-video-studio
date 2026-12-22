FROM python:3.13-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MAX_UPLOAD_MB=500 \
    CHUNK_SIZE_BYTES=5242880 \
    MAX_JOB_FRAMES=1800

COPY requirements-server.txt .
RUN pip install --no-cache-dir -r requirements-server.txt

COPY ascii_engine.py generate_demo.py server.py ./
COPY web ./web

EXPOSE 8000

CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-8000} --timeout-keep-alive 65"]
