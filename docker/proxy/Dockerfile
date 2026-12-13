FROM node:24-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS base
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --production --frozen-lockfile --ignore-scripts --non-interactive --registry https://registry.npmjs.org && yarn cache clean
COPY gateway.js server.js ./
USER node

FROM base AS test
COPY gateway.test.js ./
RUN node --test gateway.test.js

FROM base AS runtime
EXPOSE 9000
CMD ["node", "server.js"]
