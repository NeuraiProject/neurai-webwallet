FROM node:24-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS build
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --ignore-scripts --non-interactive --registry https://registry.npmjs.org
COPY .terserrc .postcssrc tsconfig.json update-build-date.js ./
COPY src/ src/
COPY public/ public/
# Only this image uses same-origin sockets. Nginx further restricts wss: to
# the current host with an HTTP CSP header (the two policies intersect).
RUN sed -i 's|wss://wallet-main-wss.neurai.org wss://wallet-testnet-wss.neurai.org|wss:|' public/index.html \
    && NEURAI_WSS_PROXY=1 npm run build:all

FROM nginx:stable-alpine@sha256:f0727776f9401cbf050049551a438f4a5343b007220b14c9432af54a0bb9a849
COPY docker/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /app/dist/ /srv/wallet/
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]
