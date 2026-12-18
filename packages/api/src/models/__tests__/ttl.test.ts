describe('ttlIndexOptions', () => {
  afterEach(() => {
    jest.resetModules();
    delete process.env.MONGO_TTL_INDEXES;
  });

  it('sets expireAfterSeconds by default', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, n/no-missing-require -- the @/ alias is resolved by jest
      const { ttlIndexOptions } = require('@/models/ttl');
      expect(ttlIndexOptions(30 * 1000)).toEqual({ expireAfterSeconds: 30 });
    });
  });

  it('omits expiry when MONGO_TTL_INDEXES=false', () => {
    process.env.MONGO_TTL_INDEXES = 'false';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports, n/no-missing-require -- the @/ alias is resolved by jest
      const { ttlIndexOptions } = require('@/models/ttl');
      expect(ttlIndexOptions(30 * 1000)).toEqual({});
    });
  });
});
