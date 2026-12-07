FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends nodejs npm \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY scripts/ ./scripts/
COPY wbr_template.xlsx ./
COPY job.mjs ./

CMD ["node", "--max-old-space-size=3584", "job.mjs"]
