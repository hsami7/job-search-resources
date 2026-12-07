# jobPilot 2 in one container: the app, Chromium (for Take control, forms and PDFs) and OCR for scanned CVs.
FROM node:26-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium tesseract-ocr tesseract-ocr-fra tesseract-ocr-ara poppler-utils \
      fonts-noto-core fonts-dejavu-core ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*

# Official CLIs, for using a Claude or ChatGPT subscription instead of an API key.
RUN npm install -g @anthropic-ai/claude-code@2.1.337 @openai/codex@0.174.0 && npm cache clean --force

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY web ./web
COPY scripts ./scripts

# HOME=/data so the encryption key file (~/.config/jobpilot) lives in the volume with the database.
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOME=/data JOBPILOT_DATA=/data HOST=0.0.0.0 PORT=4320 \
    JOBPILOT_BROWSER=/usr/bin/chromium JOBPILOT_HEADLESS=1 JOBPILOT_NO_SANDBOX=1 \
    JOBPILOT_ALLOWED_HOSTS=localhost,127.0.0.1 JOBPILOT_PRINT_LINK=1 \
    JOBPILOT_OCR_LANG=fra+eng+ara
VOLUME /data
EXPOSE 4320
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:4320/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.js"]
