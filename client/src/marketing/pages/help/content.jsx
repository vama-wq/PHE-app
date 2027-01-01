// Words for the Help page: the glossary, "where things are" and the questions.
// Plain English for a busy owner. Facts here come from the agents' own instructions and the
// owner's decisions (dates kept so it is clear why something is the way it is).
import {
  Bot, CalendarClock, Factory, FolderOpen, Globe, Mail, MailCheck, Tag,
} from 'lucide-react';
import { TOUCH_EXPLAINED } from '../../labels';

export const TENDER_ROOT = '/Users/vamashah/Desktop/Prime Tender Consultant/Tenders';

// ── Glossary ────────────────────────────────────────────────────────────────
// { id, term, body, link?: { to, label } }   (to = a dashboard route)
export const GLOSSARY = [
  {
    id: 'list',
    term: 'List',
    body: 'A group of leads that belong together, such as "Israel" or "Met at stall ★". Each campaign is written for one list.',
    link: { to: '/leads', label: 'See leads by list' },
  },
  {
    id: 'lead',
    term: 'Lead',
    body: 'A company or person who might buy from PHE: someone who sent an enquiry, someone met at an expo, or a company found by research.',
    link: { to: '/leads', label: 'Open Leads' },
  },
  {
    id: 'status',
    term: 'Status',
    body: 'Where a lead stands, in words: New, Contacted, Replied, Interested, Quoted, Won, Not interested or Left out. "Not interested" and "Left out" stop every campaign message to that lead.',
    link: { to: '/leads', label: 'Open Leads' },
  },
  {
    id: 'touch',
    term: 'Touch',
    body: `${TOUCH_EXPLAINED} A campaign plans its touches in order (Touch 1, Touch 3, Touch 4…). The stall ★ campaign has no Touch 2.`,
    link: { to: '/campaigns', label: 'See touches on Campaigns' },
  },
  {
    id: 'tier',
    term: 'Tier',
    body: 'How promising a stall ★ contact is. Tier A first (you call them after Touch 1), then Tier B (called after Touch 4), then Tier C. Tier X contacts get no campaign messages.',
    link: { to: '/campaigns', label: 'See tiers on Campaigns' },
  },
  {
    id: 'stall-star',
    term: 'Stall ★',
    body: 'Visitors to the PHE stall at Khadya Khurak 2026 who were marked with a star as most promising. The agents send this campaign; the dashboard only shows how it is going.',
    link: { to: '/campaigns', label: 'See the stall ★ campaign' },
  },
  {
    id: 'on-hold',
    term: 'On hold',
    body: 'Paused on purpose. Since 29 Dec 2026 every cold email list is on hold until you approve a new campaign for it.',
    link: { to: '/agents#switches', label: 'See what is on hold' },
  },
  {
    id: 'draft',
    term: 'Draft',
    body: 'An email written and saved in Gmail → Drafts but not sent. Agents write drafts; you read them and press Send.',
  },
  {
    id: 'scheduled',
    term: 'Scheduled',
    body: 'An email set to send itself later. It waits in Gmail → Scheduled. The Gmail agent schedules each new batch of stall ★ emails for the same afternoon (India time).',
  },
  {
    id: 'bounce',
    term: 'Bounce',
    body: 'An email that came back undelivered, usually because the address is wrong or no longer used. The agents stop writing to that address.',
  },
  {
    id: 'legit-check',
    term: 'Legit check',
    body: 'Before adding a new enquiry, the enquiries agent looks the company up (its website, business listings, Google Maps) and checks the request makes sense. The result is Verified business, Likely genuine, Unverified (nothing found either way) or Suspicious. Suspicious ones are never added and get no draft.',
    link: { to: '/leads', label: 'See enquiries' },
  },
  {
    id: 'agent',
    term: 'Agent',
    body: 'A Claude helper on your Mac that does one job, such as catching enquiries or writing the daily report. Some run at set times; some only when you press Run now.',
    link: { to: '/agents', label: 'See every agent' },
  },
  {
    id: 'run-now',
    term: 'Run now',
    body: 'The button in the Claude app (Scheduled → the agent) that starts an agent straight away.',
    link: { to: '/agents#how-to-run', label: 'How to run an agent' },
  },
  {
    id: 'updated',
    term: '"Updated … ago"',
    body: 'How old the figures from your Mac are. Your Mac sends a fresh summary every 30 minutes while it is awake. After 3 hours an amber note warns that the Mac may be asleep.',
  },
];

// ── Where things are ────────────────────────────────────────────────────────
// href = a normal link (opens in a new tab); to = a dashboard route; path = Mac path to copy.
export const PLACES = [
  {
    id: 'gmail-drafts',
    icon: Mail,
    name: 'Gmail → Drafts',
    what: 'Emails the agents wrote for you: answers to enquiries and replies, and campaign emails. Read, change if needed, and press Send.',
    href: 'https://mail.google.com/mail/#drafts',
    linkLabel: 'Open Drafts',
  },
  {
    id: 'gmail-scheduled',
    icon: CalendarClock,
    name: 'Gmail → Scheduled',
    what: 'Emails set to send themselves later, such as the stall ★ batch the Gmail agent schedules for the afternoon.',
    href: 'https://mail.google.com/mail/#scheduled',
    linkLabel: 'Open Scheduled',
  },
  {
    id: 'gmail-labels',
    icon: Tag,
    name: 'Gmail labels',
    what: 'The enquiries agent puts the label "PHE Enquiry" on every enquiry it handled; the replies agent puts "PHE Prospect Reply" on every lead reply it sorted. Drafts carry no label.',
    links: [
      { href: 'https://mail.google.com/mail/#label/PHE+Enquiry', label: 'PHE Enquiry' },
      { href: 'https://mail.google.com/mail/#label/PHE+Prospect+Reply', label: 'PHE Prospect Reply' },
    ],
  },
  {
    id: 'report',
    icon: MailCheck,
    name: 'Daily report email',
    what: 'Arrives every evening at about 6:30 pm: enquiries, replies, drafts waiting, the stall ★ campaign and tenders.',
  },
  {
    id: 'factory-app',
    icon: Factory,
    name: 'The factory app',
    what: 'Orders, production, inventory and accounts. Marketing has moved out of it into this dashboard; both use the same login and the same data.',
    href: '/',
    external: false,
    linkLabel: 'Open the factory app',
  },
  {
    id: 'website',
    icon: Globe,
    name: 'Your website',
    what: 'phe.co.in: the heater and application pages and the blog. Search and visitor figures are on Website & SEO.',
    href: 'https://www.phe.co.in',
    linkLabel: 'Open phe.co.in',
    to: '/website',
    toLabel: 'See Website & SEO',
  },
  {
    id: 'tender-folders',
    icon: FolderOpen,
    name: 'Tender folders (on your Mac)',
    what: 'One folder per tender, named "<tender ID> - <buyer>", holding the tender papers, the bid / no-bid report and the bid papers. Copy the path, then in Finder choose Go → Go to Folder and paste it.',
    path: TENDER_ROOT,
    to: '/tenders',
    toLabel: 'See tenders',
  },
  {
    id: 'claude-scheduled',
    icon: Bot,
    name: 'Claude app → Scheduled',
    what: 'Where every agent lives on your Mac. Open an agent there to see its sessions or press Run now.',
    to: '/agents',
    toLabel: 'See every agent',
  },
];

// ── Questions ───────────────────────────────────────────────────────────────
// { id, q, a: node, link?: { to, label } }   (a is JSX, so this file is .jsx)
export const FAQ = [
  {
    id: 'old-numbers',
    q: 'Why does a number say it may be old?',
    a: (
      <>
        <p>
          Figures about agents, Gmail, the stall ★ campaign, SEO, the blog, social posts and tenders live in files on your Mac.
          A small job on the Mac sends a summary here every 30 minutes. If the Mac is asleep, shut or offline, nothing new
          arrives, so after 3 hours the dashboard shows an amber note: &ldquo;Your Mac may be asleep, so these figures may be old.&rdquo;
        </p>
        <p className="mt-2">
          Wake the Mac and keep it online, and the figures catch up within 30 minutes. Leads and their statuses come straight
          from the app, so they are always current.
        </p>
      </>
    ),
  },
  {
    id: 'whatsapp-stopped',
    q: 'Why is the WhatsApp campaign stopped?',
    a: (
      <>
        <p>
          On 16 Nov 2026 WhatsApp restricted your number after 49 first-contact campaign messages in one day. To protect the
          number, cold campaign WhatsApp messages stay stopped until you decide how to continue, and this dashboard has no
          WhatsApp send buttons.
        </p>
        <p className="mt-2">
          The stall ★ WhatsApp follow-ups are different: they go only to people you met at the stall, only in runs you start
          yourself, at most 10 at a sitting and 20 a day, and they stop at any warning sign.
        </p>
      </>
    ),
    link: { to: '/agents#switches', label: 'See the safety switches' },
  },
  {
    id: 'instagram-paused',
    q: 'Why is Instagram paused?',
    a: (
      <p>
        Instagram disabled the PHE account on 26 Nov 2026 after automated posting. Instagram is paused in every agent and shows
        only as &ldquo;Paused&rdquo; here. A new account would have to be set up and used by hand first, and it restarts only when you
        say so in a chat.
      </p>
    ),
  },
  {
    id: 'zoho-salesnav',
    q: 'Why are Zoho and Sales Navigator not used?',
    a: (
      <p>
        Zoho email campaigns were paused on 14 Nov 2026; cold emails moved to one-to-one Gmail drafts instead. You cancelled
        LinkedIn Sales Navigator on 30 Dec 2026, so its agent stays off.
      </p>
    ),
  },
  {
    id: 'ask-claude',
    q: 'What happens when I press an “Ask Claude” button?',
    a: (
      <>
        <p>
          A box opens that shows exactly what Claude will do. Press &ldquo;Yes, ask Claude&rdquo; and a helper on your Mac picks it up
          within 30 minutes (11 am to 8 pm, Monday to Saturday, while the Mac is on). The item then shows &ldquo;Claude is on
          it&rdquo;, and &ldquo;Done&rdquo; with what was done. You can cancel while it is still waiting.
        </p>
        <p className="mt-2">
          No button sends an email, WhatsApp or LinkedIn message, spends money or deletes anything. Emails Claude writes wait in
          your Gmail Drafts for you to press Send.
        </p>
      </>
    ),
    link: { to: '/', label: 'See your requests on Today' },
  },
  {
    id: 'approve-blog',
    q: 'How do I approve a blog topic?',
    a: (
      <ol className="list-decimal space-y-1 pl-5">
        <li>The Monday SEO report suggests topics. They show on Website &amp; SEO → Blog, and on Today, as waiting for your yes.</li>
        <li>Press Approve (or &ldquo;Approve and write now&rdquo;) under the topic, check what Claude will do, and say yes.</li>
        <li>The blog agent writes the article and shows it to you. It goes on phe.co.in only after you reply &ldquo;yes&rdquo; in its chat.</li>
      </ol>
    ),
    link: { to: '/website?view=blog', label: 'See suggested topics' },
  },
  {
    id: 'approve-social',
    q: 'How do I approve a social week?',
    a: (
      <ol className="list-decimal space-y-1 pl-5">
        <li>Every Thursday the social agent plans the Monday, Wednesday and Friday posts.</li>
        <li>Open Social &amp; LinkedIn. Weeks waiting for you are marked &ldquo;Waiting for your OK&rdquo;.</li>
        <li>Check the posts and approve the week. The agent then schedules exactly what you saw.</li>
        <li>If it has to change anything later, the week comes back for a fresh OK.</li>
      </ol>
    ),
    link: { to: '/social', label: 'Open Social & LinkedIn' },
  },
  {
    id: 'approve-bid',
    q: 'How do I decide on a tender?',
    a: (
      <>
        <p>
          Type &lsquo;tenders&rsquo; in a Claude chat: it reads the new alerts, forwards the ones PHE can make to the GEM &amp; TENDER
          group, and saves the papers that come back. The tender agent then researches them and shows you a bid / no-bid report
          in its own chat. It prepares the bid papers only for the tenders you approve.
        </p>
        <p className="mt-2">
          You can also answer on the Tenders page or on Today: press &ldquo;Go for it&rdquo; or &ldquo;No bid&rdquo; under a tender. Claude
          records your answer in the tender register, and the tender agent still asks you before anything goes to the consultant.
        </p>
      </>
    ),
    link: { to: '/tenders', label: 'See tenders' },
  },
  {
    id: 'start-agent',
    q: 'How do I start an agent myself?',
    a: <p>In the Claude app on your Mac: Scheduled → the agent → Run now. The Agents page shows each agent&apos;s name as it appears in the app.</p>,
    link: { to: '/agents#how-to-run', label: 'How to run an agent' },
  },
  {
    id: 'no-send-delete',
    q: 'Can I send messages or delete leads from here?',
    a: (
      <p>
        No. WhatsApp and Zoho campaigns are stopped, so there are no send buttons, and nothing is ever deleted from this
        dashboard. The &ldquo;Ask Claude&rdquo; buttons never send or delete either. Deletes are done in a chat with Claude, with a
        backup made first.
      </p>
    ),
  },
  {
    id: 'who-sees',
    q: 'Who can see this dashboard?',
    a: <p>Only you. It needs the owner login; other people with a factory app login cannot open it.</p>,
  },
];
