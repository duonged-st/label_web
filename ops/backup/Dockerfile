FROM minio/minio:latest AS mc-bin
FROM mongo:8

COPY --from=mc-bin /usr/bin/mc /usr/local/bin/mc

RUN apt-get update \
  && apt-get install -y --no-install-recommends cron jq tzdata ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /scripts
COPY scripts/ /scripts/
RUN chmod +x /scripts/*.sh

ENTRYPOINT ["/scripts/entrypoint.sh"]
