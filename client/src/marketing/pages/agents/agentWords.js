// Words, icons and groups for the Agents page. Live facts (what, when, last run, where the
// work goes, what it never does) come from the `agents` snapshot; this file only adds the
// friendly touches: an icon, where on this dashboard its results show, and the mode pill.
import {
  Ban, Bot, CalendarDays, Clock, Compass, FileText, Gavel, Hand, Inbox, Instagram, Linkedin, Mail, MailOpen,
  MessageCircle, MessageSquare, PauseCircle, PenLine, TrendingUp,
} from 'lucide-react';
import { AGENTS, agentName } from '../../labels';
import { daysPerWeek } from './cron';

const ICONS = {
  'phe-enquiries': Inbox,
  'phe-outreach-replies': MailOpen,
  'phe-whatsapp-replies': MessageCircle,
  'phe-gmail-outreach': Mail,
  'phe-whatsapp-campaign': MessageSquare,
  'phe-outreach-report': FileText,
  'phe-seo-report': TrendingUp,
  'phe-blog-agent': PenLine,
  'phe-social-agent': CalendarDays,
  'phe-linkedin-check': Linkedin,
  'phe-tenders': Gavel,
  'phe-instagram-growth': Instagram,
  'phe-salesnav': Compass,
};
export const agentIcon = (id) => ICONS[id] || Bot;

// Where on this dashboard the agent's results can be seen.
const RESULTS = {
  'phe-enquiries': { to: '/leads', label: 'See enquiries on Leads' },
  'phe-outreach-replies': { to: '/leads', label: 'See replies on Leads' },
  'phe-whatsapp-replies': { to: '/leads', label: 'See replies on Leads' },
  'phe-gmail-outreach': { to: '/campaigns', label: 'See it on Campaigns' },
  'phe-whatsapp-campaign': { to: '/campaigns', label: 'See it on Campaigns' },
  'phe-seo-report': { to: '/website', label: 'See figures on Website & SEO' },
  'phe-blog-agent': { to: '/website', label: 'See blog topics on Website & SEO' },
  'phe-social-agent': { to: '/social', label: 'See the plan on Social & LinkedIn' },
  'phe-linkedin-check': { to: '/social', label: 'See invites on Social & LinkedIn' },
  'phe-tenders': { to: '/tenders', label: 'See tenders' },
};
export const agentResults = (id) => RESULTS[id] || null;

/** Plain name: the dashboard's friendly name, else the app's name without the "PHE" prefix and the times. */
export function plainAgentName(agent) {
  if (AGENTS[agent.id]) return agentName(agent.id);
  const raw = String(agent.name || '').replace(/^PHE\s+/i, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : agentName(agent.id);
}

/** What it does: the live line from the snapshot, else the dashboard's own line. */
export const agentWhat = (agent) => agent.what || AGENTS[agent.id]?.does || null;

/** The mode pill. Off agents say why in one word: Paused (Instagram) or Cancelled (Sales Navigator). */
export function modePill(agent) {
  if (agent.mode === 'timer') {
    return { label: 'On timer', tone: 'green', icon: Clock, what: 'Runs by itself at the set times, while your Mac is on and the Claude app is open.' };
  }
  if (agent.mode === 'run-now') {
    return { label: 'Run now only', tone: 'navy', icon: Hand, what: 'Never runs by itself. It starts only when you press Run now in the Claude app.' };
  }
  const note = `${agent.off_note || ''} ${agent.schedule_human || ''} ${agent.name || ''}`;
  if (/cancel/i.test(note)) return { label: 'Cancelled', tone: 'gray', icon: Ban, what: 'Switched off for good. It will not run.' };
  if (/paus/i.test(note)) return { label: 'Paused', tone: 'amber', icon: PauseCircle, what: 'Switched off on purpose. It will not run until you say so in a chat.' };
  return { label: 'Off', tone: 'gray', icon: PauseCircle, what: 'Switched off. It will not run.' };
}

/**
 * Which group a card goes in:
 *   daily   – on a timer, 5 or more days a week (every day, or every weekday)
 *   weekly  – on a timer, fewer days a week
 *   run-now – only when she presses Run now
 *   off     – paused or cancelled
 */
export function agentGroup(agent) {
  if (agent.mode === 'timer') {
    const dpw = daysPerWeek(agent.cron);
    return dpw !== null && dpw < 5 ? 'weekly' : 'daily';
  }
  if (agent.mode === 'run-now') return 'run-now';
  return 'off';
}

export const GROUPS = [
  {
    id: 'daily',
    title: 'Every day',
    what: 'These run by themselves every day (or every weekday) at the times shown.',
    empty: 'No agent runs every day right now.',
  },
  {
    id: 'weekly',
    title: 'Weekly',
    what: 'These run by themselves on one or a few days each week.',
    empty: 'No agent runs on a weekly timer right now.',
  },
  {
    id: 'run-now',
    title: 'Only when you press Run now',
    what: 'These never start by themselves. Open the Claude app and press Run now when you have time to answer their questions.',
    empty: 'Every agent is on a timer or switched off.',
  },
  {
    id: 'off',
    title: 'Off',
    what: 'Switched off on purpose. They will not run, and nothing here can switch them back on.',
    empty: 'No agent is switched off.',
  },
];
