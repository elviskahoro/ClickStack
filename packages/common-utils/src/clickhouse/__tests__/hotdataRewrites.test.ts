import { rewriteForHotdata as r, selectListNames } from '../hotdataRewrites';

describe('rewriteForHotdata', () => {
  it('rewrites bitAnd, including nested and inside other calls', () => {
    expect(r('SELECT 1 WHERE bitAnd(Flags, 1) = 0')).toBe(
      'SELECT 1 WHERE ((Flags) & (1)) = 0',
    );
    expect(r('x AND bitAnd(f(a, b), bitAnd(c, 2)) > 0')).toBe(
      'x AND ((f(a, b)) & (((c) & (2)))) > 0',
    );
  });
  it('leaves string literals alone', () => {
    expect(r("SELECT 'bitAnd(a, b)' , bitOr(a, b)")).toBe(
      "SELECT 'bitAnd(a, b)' , ((a) | (b))",
    );
  });
  it('rewrites mapContains', () => {
    expect(r("WHERE mapContains(LogAttributes, 'k')")).toBe(
      "WHERE (LogAttributes['k'] IS NOT NULL)",
    );
  });
  it('leaves LIMIT BY untouched (hotdata-cli#386 fixed upstream)', () => {
    expect(
      r(
        'SELECT a FROM t ORDER BY b LIMIT 1 BY ServiceName, SpanId SETTINGS x = 1',
      ),
    ).toBe(
      'SELECT a FROM t ORDER BY b LIMIT 1 BY ServiceName, SpanId SETTINGS x = 1',
    );
    expect(r('SELECT a FROM t LIMIT 5')).toBe('SELECT a FROM t LIMIT 5');
  });

  it('rewrites array predicates and functional operators', () => {
    expect(r("WHERE hasAny(a, array('x', 'y'))")).toBe(
      "WHERE arrays_overlap(a, array('x', 'y'))",
    );
    expect(r('WHERE hasAll(a, b)')).toBe('WHERE array_has_all(a, b)');
    expect(r('SELECT divide(sum(a), count(b))')).toBe(
      'SELECT ((sum(a)) / (count(b)))',
    );
    expect(r('SELECT negate(plus(a, 1))')).toBe('SELECT (-(((a) + (1))))');
  });

  it('turns indexHint into true, including subquery arguments', () => {
    expect(
      r(
        'WHERE x = 1 AND indexHint((_part, _part_offset) IN (SELECT tuple(_part, _part_offset) FROM t))',
      ),
    ).toBe('WHERE x = 1 AND true');
  });
});

describe('selectListNames', () => {
  it('names columns like ClickHouse: alias, else the expression text', () => {
    expect(
      selectListNames(
        "SELECT Timestamp, round(Duration / 1e6), count() AS c, toStartOfInterval(toDateTime(Timestamp), INTERVAL 30 minute) AS `__hdx_time_bucket`, 'a,b' FROM t WHERE x = 1",
      ),
    ).toEqual([
      'Timestamp',
      'round(Duration / 1e6)',
      'c',
      '__hdx_time_bucket',
      "'a,b'",
    ]);
  });

  it('declines queries it cannot name', () => {
    expect(selectListNames('SELECT * FROM t')).toBeUndefined();
    expect(selectListNames('SELECT a.* FROM t a')).toBeUndefined();
    expect(
      selectListNames('WITH x AS (SELECT 1) SELECT * FROM x'),
    ).toBeUndefined();
    expect(selectListNames('SELECT 1')).toBeUndefined();
  });
});
