import { TeamDirectory } from '@/components/team-directory';

/**
 * "הצוות" on the field surface. Cached on the phone (lib/team-directory.ts),
 * so a technician with no signal still reaches a colleague's number.
 */
export default function FieldTeamScreen() {
  return <TeamDirectory />;
}
