FROM node:24-alpine
WORKDIR /app
COPY lib/proof ./lib/proof
COPY services ./services
RUN mkdir -p /data && chown node:node /data
USER node
ENV POT_STATE_DIR=/data
VOLUME ["/data"]
CMD ["node","services/indexer.mjs"]
