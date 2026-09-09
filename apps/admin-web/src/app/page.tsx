import { redirect } from 'next/navigation';

export default function RootPage() {
  // Tickets is the screen that is actually wired to the API; the dashboard is
  // still a placeholder, so landing there first would be misleading.
  redirect('/tickets');
}
