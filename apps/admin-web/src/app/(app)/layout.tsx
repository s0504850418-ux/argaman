import Link from 'next/link';

/**
 * Admin shell navigation. Sections exist from the start so vertical slices can
 * land into a real place in the interface instead of a scratch page; each one
 * is filled in by its own phase.
 */
const NAV_SECTIONS = [
  { href: '/dashboard', label: 'לוח בקרה' },
  { href: '/customers', label: 'לקוחות ואתרים' },
  { href: '/scheduling', label: 'לוח ביקורים' },
  { href: '/tickets', label: 'קריאות' },
  { href: '/approvals', label: 'אישורים' },
  { href: '/finance', label: 'כספים' },
  { href: '/notifications', label: 'התראות' },
] as const;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <nav className="w-56 shrink-0 border-e border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="mb-6 text-lg font-semibold tracking-tight">ארגמן</div>
        <ul className="space-y-1">
          {NAV_SECTIONS.map((section) => (
            <li key={section.href}>
              <Link
                href={section.href}
                className="block rounded-md px-3 py-2 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
              >
                {section.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <main className="flex-1 p-8">{children}</main>
    </div>
  );
}
