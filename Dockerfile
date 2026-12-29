# Panopta: FastAPI app served by uvicorn. Build: docker build -t panopta .
FROM python:3.13-slim

# rasterio's bundled GDAL links against the system expat, which the slim image leaves out.
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/opt/venv PATH="/opt/venv/bin:$PATH"

WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY app ./app
RUN useradd --create-home --uid 10001 globe && mkdir -p /srv/.cache && chown globe /srv/.cache
USER globe

EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:4173/healthz', timeout=4)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4173", "--proxy-headers"]
