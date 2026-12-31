// The dashboard's pages, in sidebar order. Each has an icon and a one-line subtitle
// so it is clear where to go without opening anything.
import { Bot, Gavel, Globe, LifeBuoy, Megaphone, Share2, Sun, Users } from 'lucide-react';

export const NAV = [
  { to: '/', label: 'Today', sub: 'What needs you today', icon: Sun, end: true },
  { to: '/leads', label: 'Leads', sub: 'Enquiries, replies and every lead', icon: Users },
  { to: '/campaigns', label: 'Campaigns', sub: 'Email campaigns and who to call', icon: Megaphone },
  { to: '/website', label: 'Website & SEO', sub: 'Google clicks, keywords and blog', icon: Globe },
  { to: '/social', label: 'Social & LinkedIn', sub: 'Posts to approve, invites, thank-yous', icon: Share2 },
  { to: '/tenders', label: 'Tenders', sub: 'Closing dates and bid decisions', icon: Gavel },
  { to: '/agents', label: 'Agents', sub: 'Which agent does what, and when', icon: Bot },
  { to: '/help', label: 'Help', sub: 'What each word and number means', icon: LifeBuoy },
];

/** The nav item for a path inside the dashboard ('/leads', '/leads?id=3' …). */
export function navFor(pathname) {
  const p = (pathname || '/').replace(/\/+$/, '') || '/';
  if (p === '/') return NAV[0];
  return NAV.find((n) => n.to !== '/' && (p === n.to || p.startsWith(`${n.to}/`))) || null;
}
