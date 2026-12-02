FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements-cloud.txt .
RUN pip install --no-cache-dir -r requirements-cloud.txt && useradd --create-home appuser
COPY . .
USER appuser
CMD ["sh", "-c", "exec gunicorn --workers 1 --threads 8 --timeout 60 --bind 0.0.0.0:${PORT:-8080} cloud:application"]
