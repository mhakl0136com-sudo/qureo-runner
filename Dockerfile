FROM mcr.microsoft.com/playwright:v1.55.0-noble
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
RUN npx playwright install firefox
COPY . .
ENV MAX_CONCURRENT_JOBS=1
ENV NODE_OPTIONS=--max-old-space-size=256
EXPOSE 10000
CMD ["node", "server.js"]
