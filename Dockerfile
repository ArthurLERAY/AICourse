FROM node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
WORKDIR /app
RUN npm install --global pnpm@11.22.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY server.ts auth.ts config.ts names.ts views.ts create-trainer.ts ./
COPY public ./public
ENV PORT=3000
USER node
CMD ["node", "server.ts"]
