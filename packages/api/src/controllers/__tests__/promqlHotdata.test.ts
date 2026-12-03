import { connectionServesPrometheusHttpApi } from '@/controllers/promql';

describe('PromQL on Hotdata connections', () => {
  it('never probes a Hotdata connection for the Prometheus HTTP API', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(
      connectionServesPrometheusHttpApi({
        id: 'c1',
        host: 'https://api.hotdata.dev/v1',
        username: '',
        password: 'key',
        backend: 'hotdata',
      }),
    ).resolves.toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
