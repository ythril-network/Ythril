# Ythril document-conversion sidecar (PDF / DOCX / EPUB → text and pictures): the maker's unstructured-api 0.1.16, with the
# packages raised that still have critical security holes in it (Q-1224). This service reads files anybody uploads, so a hole in
# one of its libraries can be reached with a prepared file.
#
# Only packages change. The user, the start command, the models baked into the image and the settings docker-compose.yml passes
# stay the maker's. Kubernetes cannot build an image and runs the maker's own; docs/dependencies.md names what stays open there.
#
# Upstream licence: Apache-2.0 (see LICENSES.md). Base image digest-pinned; the same digest stands in
# kubernetes/manifests/ythril-deployment.yaml. Refresh:
#   docker buildx imagetools inspect downloads.unstructured.io/unstructured-io/unstructured-api:0.1.16
FROM downloads.unstructured.io/unstructured-io/unstructured-api:0.1.16@sha256:2cb743acbd3db1cc42f73cd76615500c413be11a7abc6a73e079382f7b58a5c4

# A folder of its own: in the maker's home folder uv would read the pyproject.toml of their service and apply its settings.
WORKDIR /opt/ythril-sidecar
COPY requirements.txt known-conflicts.txt ./

USER notebook-user

# --no-deps: nothing but the listed packages may change. --require-hashes: a file the index serves under the same version but
# with other bytes stops the build. --python: the environment the maker's service runs in.
RUN uv pip install --python /home/notebook-user/.local/bin/python --no-cache --no-deps --require-hashes -r requirements.txt

# With --no-deps nothing resolves the requirements, so they are asked for here. The answer has to be the tracked list, line for
# line: one more conflict stops the build, and so does one that is gone.
RUN grep '^The package ' known-conflicts.txt | sort > /tmp/known-conflicts.txt; \
    { uv pip check --python /home/notebook-user/.local/bin/python 2>&1 || true; } | grep '^The package ' | sort | diff /tmp/known-conflicts.txt - \
    && rm /tmp/known-conflicts.txt

WORKDIR /home/notebook-user
