# whisper sidecar — third-party licenses

The sidecar's own file (`Dockerfile`) is part of Ythril and under Ythril's license. It is a **derivative of the
upstream `fedirz/faster-whisper-server` image (MIT)**: it changes only file permissions, environment and the start
command, so the image can run as a non-root user on a read-only root. It adds no package and **bakes in no model**.

| Component | Version | License | Notes |
|---|---|---|---|
| faster-whisper-server | `latest-cpu`, digest-pinned in the Dockerfile | MIT | The upstream image this one is built from. |
| Whisper models (Systran faster-whisper conversions) | fetched by the `whisper-models` service | MIT | Downloaded by the operator's own install into a volume, not shipped in the image. See `NOTICE`. |

The image is built on the operator's machine by `docker compose` and is never published, so the upstream image's
own notices travel with it unchanged.
