// HydroXCPCIO modification: use only bundled and site-managed school logos.
import { DEFAULT_SCHOOL_LOGO } from './logos.js';

export function applySchoolLogos(contest) {
  const localLogo = (value) => typeof value === 'string' &&
    (value.startsWith('/hydro-resolver/') || /^\/xcpcio-school-logos\/[0-9a-f]{64}\.png$/.test(value)) ? value : DEFAULT_SCHOOL_LOGO;
  return {
    ...contest,
    organizations: (contest.organizations || []).map((org) => ({ ...org, logo: localLogo(org.logo) })),
    teams: (contest.teams || []).map((team) => ({ ...team, logo: localLogo(team.logo) })),
  };
}
