# One image for every service. What it runs is decided when it starts,
# for example: python -m shop.catalog
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY shop shop
COPY control control
USER 1000
ENV PYTHONUNBUFFERED=1
CMD ["python", "-m", "shop.web"]
