import { redirect } from 'next/navigation';

export default function RootPage() {
  // The dashboard is the office's first screen: what is waiting, and how late
  // it is. Anyone whose role cannot read it is redirected on by the shell.
  redirect('/dashboard');
}
