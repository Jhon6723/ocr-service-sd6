# Build context: pocs/acl-poc (repo-relative)
# Paperless image with the ACL parser plugin pre-installed via pip.
# The plugin registers itself through the "paperless_ngx.parsers" entry point.
FROM ghcr.io/paperless-ngx/paperless-ngx:latest
COPY paperless-plugin /opt/paperless-acl-parser
RUN pip install --no-cache-dir /opt/paperless-acl-parser
