// LinkedIn network → "All people": everyone the LinkedIn agent found, with search, a status
// filter and a list filter (all kept in the address bar), plus progress by list.
// Same endpoints as the old page: GET /api/linkedin/people, POST /api/linkedin/people/:id/skip.
import { useMemo } from 'react';
import { Undo2, X } from 'lucide-react';
import {
  Button, Card, DataTable, ErrorBox, Loading, SearchBox, fmtDate, fmtNum, useQueryParam,
} from '../../ui';
import { Chips, OutLink, useChoiceParam, useSetParams } from './shared';
import { PERSON_STATUS, PersonStatusPill, isSalesNavLink, personStatus } from './linkedinBits';

const WHO = ['unsent', 'pending', 'connected', 'thanked', 'skipped', 'any'];
// "Accepted" counts everyone who accepted, thanked or not (the same as the Accepted number above).
const matches = (p, who) => {
  if (who === 'any') return true;
  if (who === 'connected') return !!p.accepted_on && !p.skipped_at;
  return personStatus(p) === who;
};
const DEFAULTS = { who: 'unsent' };
const ORDER = { unsent: 0, pending: 1, accepted: 2, thanked: 3, skipped: 4 };

export default function PeopleTab({ people, busy, post, onSkip }) {
  const [q, setQ] = useQueryParam('q', '');
  const [list, setList] = useQueryParam('list', '');
  const who = useChoiceParam('who', WHO);
  const setParams = useSetParams(DEFAULTS);
  const all = useMemo(() => (Array.isArray(people.data) ? people.data : []), [people.data]);

  const lists = useMemo(() => {
    const m = new Map();
    all.forEach((p) => {
      const k = p.list_name || 'No list';
      const r = m.get(k) || { list: k, phase: p.phase || '', people: 0, invited: 0, accepted: 0, thanked: 0, left: 0, skipped: 0 };
      r.people += 1;
      if (p.sent_at) r.invited += 1;
      if (p.accepted_on) r.accepted += 1;
      if (p.thanked_at) r.thanked += 1;
      if (p.skipped_at) r.skipped += 1;
      if (!p.sent_at && !p.skipped_at && !p.accepted_on) r.left += 1;
      m.set(k, r);
    });
    return [...m.values()].sort((a, b) => String(a.phase).localeCompare(String(b.phase), 'en', { numeric: true }) || a.list.localeCompare(b.list));
  }, [all]);

  const base = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter((p) => {
      if (list && (p.list_name || 'No list') !== list) return false;
      return !s || [p.person, p.company, p.list_name, p.title, p.place].some((v) => String(v || '').toLowerCase().includes(s));
    });
  }, [all, q, list]);
  const counts = useMemo(() => {
    const c = { unsent: 0, pending: 0, accepted: 0, thanked: 0, skipped: 0, connected: 0, any: base.length };
    base.forEach((p) => {
      c[personStatus(p)] += 1;
      if (matches(p, 'connected')) c.connected += 1;
    });
    return c;
  }, [base]);
  const rows = base.filter((p) => matches(p, who));

  if (people.loading) return <Loading label="Loading everyone…" rows={6} />;
  if (people.error && !people.data) return <ErrorBox error={people.error} onRetry={people.reload} title="Could not load the people list" />;

  const columns = [
    { key: 'person', label: 'Person', sortValue: (p) => p.person,
      render: (p) => (
        <div className="min-w-0">
          {isSalesNavLink(p.profile_url) || !p.profile_url
            ? <span className="font-semibold text-slate-900">{p.person}</span>
            : <OutLink href={p.profile_url} className="font-semibold">{p.person}</OutLink>}
          {p.title && <div className="text-sm text-slate-500">{p.title}</div>}
        </div>
      ) },
    { key: 'company', label: 'Company', minWidth: '10rem', sortValue: (p) => p.company },
    { key: 'list_name', label: 'List', minWidth: '10rem', sortValue: (p) => p.list_name,
      render: (p) => <span className="text-slate-600">{p.list_name || '—'}</span> },
    { key: 'plan_date', label: 'Planned for', nowrap: true, sortValue: (p) => p.plan_date,
      render: (p) => <span className="text-slate-600">{p.plan_date ? fmtDate(p.plan_date, { year: false }) : 'Any day'}</span> },
    { key: 'status', label: 'Where it stands', minWidth: '11rem', sortValue: (p) => ORDER[personStatus(p)],
      render: (p) => <PersonStatusPill p={p} /> },
    { key: 'action', label: <span className="sr-only">Action</span>, align: 'right',
      render: (p) => {
        if (p.skipped_at) {
          return (
            <Button variant="ghost" size="sm" icon={Undo2} loading={busy === `s${p.id}`} disabled={!!busy}
              onClick={() => post(`s${p.id}`, `/linkedin/people/${p.id}/skip`, { undo: true }, `${p.person} is back in the list.`)}>
              Put back
            </Button>
          );
        }
        if (!p.sent_at) {
          return <Button variant="ghost" size="sm" icon={X} disabled={!!busy} onClick={() => onSkip(p)}>Skip</Button>;
        }
        return null;
      } },
  ];

  const listColumns = [
    { key: 'list', label: 'List', sortValue: (r) => r.list,
      render: (r) => (
        <div>
          <div className="font-medium text-slate-900">{r.list}</div>
          {r.phase && <div className="text-sm text-slate-500">Step {r.phase}</div>}
        </div>
      ) },
    { key: 'people', label: 'People', align: 'right', sortValue: (r) => r.people, render: (r) => fmtNum(r.people) },
    { key: 'invited', label: 'Invited', align: 'right', sortValue: (r) => r.invited, render: (r) => fmtNum(r.invited) },
    { key: 'accepted', label: 'Accepted', align: 'right', sortValue: (r) => r.accepted, render: (r) => fmtNum(r.accepted) },
    { key: 'thanked', label: 'Thanked', align: 'right', sortValue: (r) => r.thanked, render: (r) => fmtNum(r.thanked) },
    { key: 'left', label: 'Left to invite', align: 'right', sortValue: (r) => r.left, render: (r) => fmtNum(r.left) },
  ];

  return (
    <div className="space-y-5">
      <p className="text-[15px] text-slate-700">
        Everyone the LinkedIn agent found for you. Search, or pick a status or a list. Skip someone who is not worth inviting;
        you can put them back later.
      </p>

      <div id="li-people-filters" className="flex scroll-mt-24 flex-col gap-3 md:flex-row md:items-center">
        <SearchBox value={q} onChange={setQ} placeholder="Name, company, job or place" label="Search people" className="md:max-w-sm md:flex-1" />
        <label className="flex flex-col gap-1 text-sm font-medium text-slate-600 md:flex-row md:items-center md:gap-2">
          <span>List</span>
          <select value={list} onChange={(e) => setList(e.target.value)}
            className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 shadow-sm focus:border-navy-400 focus:outline-none focus:ring-2 focus:ring-navy-200">
            <option value="">All lists ({fmtNum(all.length)})</option>
            {lists.map((l) => <option key={l.list} value={l.list}>{l.list} ({fmtNum(l.people)})</option>)}
          </select>
        </label>
      </div>

      <Chips label="Show people who are" value={who} onChange={(v) => setParams({ who: v })} options={[
        { id: 'unsent', label: PERSON_STATUS.unsent.name, count: counts.unsent },
        { id: 'pending', label: PERSON_STATUS.pending.name, count: counts.pending },
        { id: 'connected', label: 'Accepted', count: counts.connected },
        { id: 'thanked', label: 'Thanked', count: counts.thanked },
        { id: 'skipped', label: 'Skipped', count: counts.skipped },
        { id: 'any', label: 'Everyone', count: counts.any },
      ]} />

      <DataTable columns={columns} rows={rows} rowKey="id" caption="LinkedIn people" pageSize={40}
        empty={q || list ? 'Nobody matches this search and filter. Try Everyone, or clear the search.' : 'Nobody here yet.'} />

      <Card title="Progress by list" what="How far each list has got: invited, accepted and thanked. Tap a list to see its people.">
        <DataTable columns={listColumns} rows={lists} rowKey="list" caption="Progress by list" pageSize={20}
          onRowClick={(r) => {
            setParams({ who: 'any', list: r.list });
            document.getElementById('li-people-filters')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          empty="No lists yet." />
      </Card>
    </div>
  );
}
