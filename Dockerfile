# The API, and the command that brings the database up to date.
# The base image is named by its digest as well as its tag, so the same bytes are built on every
# time.
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS install
RUN npm install --global pnpm@12.16.1
WORKDIR /app
# .dockerignore decides what gets here: only what the API needs, and never .env.
COPY . .
# Node runs the TypeScript directly, so there's no build step. It won't run TypeScript from inside
# node_modules, which is why this keeps the workspace layout instead of using `pnpm deploy`.
RUN pnpm install --frozen-lockfile --prod --filter "@eutropia/api..." --filter "@eutropia/cli..."

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app
COPY --from=install /app .
USER node
EXPOSE 3000
# To update the database instead, run this image with: node packages/db/src/migrate-cli.ts
# To load a study or make a test world: node apps/cli/src/main.ts study ...
CMD ["node", "apps/api/src/main.ts"]
