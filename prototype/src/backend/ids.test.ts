import { rawAccountId, rawCloudId, rawTeamId, siteAri, teamAri, userAri } from './ids';

describe('ids', () => {
  it.each([
    [teamAri, 'abc-123', 'ari:cloud:identity::team/abc-123'],
    [teamAri, 'ari:cloud:identity::team/abc-123', 'ari:cloud:identity::team/abc-123'],
    [rawTeamId, 'ari:cloud:identity::team/abc-123', 'abc-123'],
    [rawTeamId, 'abc-123', 'abc-123'],
    [userAri, '557058:f00', 'ari:cloud:identity::user/557058:f00'],
    [userAri, 'ari:cloud:identity::user/557058:f00', 'ari:cloud:identity::user/557058:f00'],
    [rawAccountId, 'ari:cloud:identity::user/557058:f00', '557058:f00'],
    [rawAccountId, '557058:f00', '557058:f00'],
    [siteAri, 'cloud-1', 'ari:cloud:platform::site/cloud-1'],
    [siteAri, 'ari:cloud:platform::site/cloud-1', 'ari:cloud:platform::site/cloud-1'],
    [rawCloudId, 'ari:cloud:platform::site/cloud-1', 'cloud-1'],
    [rawCloudId, 'ari:cloud:jira::site/cloud-1', 'cloud-1'],
    [rawCloudId, 'cloud-1', 'cloud-1'],
  ])('%o(%s) = %s', (fn, input, expected) => {
    expect(fn(input)).toBe(expected);
  });

  it('round-trips without double prefixes', () => {
    expect(teamAri(teamAri('t1'))).toBe('ari:cloud:identity::team/t1');
    expect(rawTeamId(teamAri(rawTeamId('t1')))).toBe('t1');
  });
});
