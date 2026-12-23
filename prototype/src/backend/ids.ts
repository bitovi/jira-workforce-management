/**
 * Raw IDs and ARIs. Every converter accepts either form, so an ID is never
 * prefixed twice or stripped of something it doesn't have.
 */
const TEAM_ARI = 'ari:cloud:identity::team/';
const USER_ARI = 'ari:cloud:identity::user/';
const SITE_ARI = 'ari:cloud:platform::site/';
const JIRA_SITE_ARI = 'ari:cloud:jira::site/';

const strip = (value: string, prefix: string) => {
  const v = value.trim();
  return v.startsWith(prefix) ? v.slice(prefix.length) : v;
};

export const rawTeamId = (id: string) => strip(id, TEAM_ARI);
export const teamAri = (id: string) => TEAM_ARI + rawTeamId(id);

export const rawAccountId = (id: string) => strip(id, USER_ARI);
export const userAri = (id: string) => USER_ARI + rawAccountId(id);

/** Accepts a raw cloud ID, a platform site ARI or a Jira site ARI (Forge's installContext). */
export const rawCloudId = (id: string) => strip(strip(id, SITE_ARI), JIRA_SITE_ARI);
export const siteAri = (id: string) => SITE_ARI + rawCloudId(id);
