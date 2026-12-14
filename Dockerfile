FROM node:24.11.0-bookworm-slim@sha256:76d0ed0ed93bed4f4376211e9d8fddac4d8b3fbdb54cc45955696001a3c91152 AS build
WORKDIR /app
COPY . .
ARG RAILWAY_GIT_COMMIT_SHA
RUN node tools/cloud-build/generate-dashboard-static-manifest.mjs --check
RUN node tools/cloud-build/build-entry.mjs build /app "$RAILWAY_GIT_COMMIT_SHA"
RUN node tools/cloud-build/source-build.mjs verify /app
# Build-only install projection. Official package.json, lock and business Core stay unchanged.
# Full Sales0.3.4 is retained. Optional media is unavailable until separate lawful setup.
RUN node tools/cloud-build/dependency-projection.mjs prepare /app /opt/nexrep-cloud-dependencies
RUN npm ci --prefix /opt/nexrep-cloud-dependencies --include=dev --ignore-scripts --no-audit --no-fund
RUN node tools/cloud-build/dependency-projection.mjs attest /opt/nexrep-cloud-dependencies
RUN cp -a /opt/nexrep-cloud-dependencies/node_modules /app/node_modules
RUN node tools/cloud-build/source-build.mjs verify /app
RUN node node_modules/typescript/bin/tsc --project tsconfig.cloud.json --pretty false

FROM node:24.11.0-bookworm-slim@sha256:76d0ed0ed93bed4f4376211e9d8fddac4d8b3fbdb54cc45955696001a3c91152
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/ /app/
COPY --from=build /opt/nexrep-cloud-dependencies/projection.receipt.json /opt/nexrep-build-info/dependencies.json
EXPOSE 8080
STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "deploy/railway/start.mjs"]
