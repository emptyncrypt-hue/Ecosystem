FROM node:22.8.0-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY config/protocolhub.json ./config/protocolhub.json
COPY services/protocolhub/server.mjs ./services/protocolhub/server.mjs
COPY services/protocolhub/cloudrun-adapter.mjs ./services/protocolhub/cloudrun-adapter.mjs
USER node
EXPOSE 8080
CMD ["node", "services/protocolhub/cloudrun-adapter.mjs"]
