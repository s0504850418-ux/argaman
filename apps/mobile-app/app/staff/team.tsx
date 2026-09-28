import { TeamDirectory } from '@/components/team-directory';

/**
 * "הצוות" on the staff surface — the owner and the office. The body, the
 * cache and the calling links live in components/team-directory.tsx, shared
 * with the field surface.
 */
export default function StaffTeamScreen() {
  return <TeamDirectory />;
}
