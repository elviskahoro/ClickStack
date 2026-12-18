import { existsSync, readFileSync, rmSync } from 'fs';

describe('mongoCa', () => {
  afterEach(() => {
    jest.resetModules();
    delete process.env.MONGO_CA_PEM;
    rmSync('/tmp/mongo-ca.pem', { force: true });
  });

  it('writes MONGO_CA_PEM to the path MONGO_URI can pin', () => {
    process.env.MONGO_CA_PEM =
      '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { MONGO_CA_PATH } = require('../mongoCa');
      // oxlint-disable-next-line security/detect-non-literal-fs-filename -- path is a trusted config/fixture directory, not user input
      expect(readFileSync(MONGO_CA_PATH, 'utf8')).toBe(
        '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n',
      );
    });
  });

  it('writes nothing when MONGO_CA_PEM is unset', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../mongoCa');
    });
    expect(existsSync('/tmp/mongo-ca.pem')).toBe(false);
  });
});
