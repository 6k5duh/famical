FROM python:3.12-slim AS app
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home calendar && mkdir /data && chown calendar:calendar /data
COPY --chown=calendar:calendar VERSION app.py calendar_sync.py calendar_holidays.py native_sync.py ./
COPY --chown=calendar:calendar server ./server
COPY --chown=calendar:calendar templates ./templates
COPY --chown=calendar:calendar static ./static
USER calendar
ENV DATA_DIR=/data PYTHONUNBUFFERED=1
EXPOSE 8000
CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "1", "--threads", "4", "--access-logfile", "-", "app:create_app()"]

FROM app AS versioned
ARG FAMICAL_VERSION
# Older builders may evaluate this intermediate stage even for the local image.
RUN test -z "$FAMICAL_VERSION" || test "$FAMICAL_VERSION" = "$(cat /app/VERSION)"
LABEL org.opencontainers.image.version="$FAMICAL_VERSION"

FROM app AS local
