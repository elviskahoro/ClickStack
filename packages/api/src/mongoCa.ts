/**
 * Writes the CA certificate from MONGO_CA_PEM to a file so MONGO_URI can pin it
 * with `tlsCAFile=/tmp/mongo-ca.pem`. A serverless function has no filesystem
 * to ship a certificate on and the driver only takes a path. Import this
 * before anything that connects (the session store connects when api-app is
 * imported).
 */
import { writeFileSync } from 'fs';

export const MONGO_CA_PATH = '/tmp/mongo-ca.pem';

if (process.env.MONGO_CA_PEM) {
  writeFileSync(MONGO_CA_PATH, `${process.env.MONGO_CA_PEM.trim()}\n`, {
    mode: 0o600,
  });
}
