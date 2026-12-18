FROM node:22-slim AS app
WORKDIR /app
RUN useradd --uid 10001 --create-home calendar && mkdir -p /data && chown calendar:calendar /data
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev
COPY --chown=calendar:calendar VERSION tsconfig.json server.ts ./
COPY --chown=calendar:calendar src ./src
COPY --chown=calendar:calendar views ./views
COPY --chown=calendar:calendar static ./static
COPY --chown=calendar:calendar native/assets/calendar.dat ./native/assets/calendar.dat
USER calendar
ENV NODE_ENV=production PORT=8000 DATA_DIR=/data
EXPOSE 8000
CMD ["node", "--no-warnings=ExperimentalWarning", "server.ts"]

FROM app AS versioned
ARG FAMICAL_VERSION
RUN test -z "$FAMICAL_VERSION" || test "$FAMICAL_VERSION" = "$(cat /app/VERSION)"
LABEL org.opencontainers.image.version="$FAMICAL_VERSION"

FROM app AS local
