FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production PORT=3000 DB_PATH=/data/ecms.db
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "server.js"]
