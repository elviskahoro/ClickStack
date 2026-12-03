# DumboDB for the Vercel deployment: TLS required, auth on, data on a volume.
# Certificates arrive as env vars (never baked into the image); see README.md.
FROM dolthub/dumbodb:0.9.2

COPY entrypoint.sh /usr/local/bin/clickstack-dumbodb-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/clickstack-dumbodb-entrypoint.sh"]
CMD []
