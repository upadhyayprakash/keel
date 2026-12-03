import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import { blank, data, heading, hint, line, ok, s, table, warn, type Block, type Span } from '../blocks';
import * as t from '../db/schema';
import { KeelError } from '../errors';
import { calendar, type CalendarEvent } from '../ics';
import type { Parsed } from '../parse';
import {
  allResources,
  allShares,
  CHANNELS,
  contacts,
  inScope,
  interactionRef,
  interactionsFor,
  isUpcoming,
  linkQueries,
  linksOf,
  meetingByRef,
  meetingRef,
  meetingsFor,
  numberedRef,
  onePerson,
  peopleById,
  personProject,
  resourceByRef,
  resourceRef,
  STAGES,
  type Contact,
  type Interaction,
  type Meeting,
  type Person,
  type Resource,
  type Stage,
} from '../people';
import type { CommitmentView, Store } from '../store';
import { bothTimes, formatWhen, localDay, parseWhen, parseZone } from '../zones';
import { describeDue, formatDay } from '../dates';
import { commitmentData, projectSpan, type Command } from './shared';

const expandHome = (path: string) => resolve(path.replace(/^~(?=$|\/)/, homedir()));

/** `text:"..."`, or `textfile:/path` for long text with quotes and line breaks. */
export async function longText(p: Parsed, key: 'text' | 'draft'): Promise<string | undefined> {
  const file = p.kv[`${key}file`];
  if (file === undefined) return p.kv[key];
  if (p.kv[key] !== undefined) throw new KeelError(`Give ${key}: or ${key}file:, not both.`);
  try {
    return (await readFile(expandHome(file), 'utf8')).replace(/\s+$/, '');
  } catch {
    throw new KeelError(`Can't read ${file}.`);
  }
}

// ---- data shapes (part of the --json contract) ----

export const interactionData = (i: Interaction, person: string, project: string | null) => ({
  ref: interactionRef(i),
  id: i.id,
  person,
  project,
  at: i.at,
  channel: i.channel,
  direction: i.direction,
  summary: i.summary,
  text: i.body,
});

export const meetingData = (m: Meeting, person: string, project: string | null) => ({
  ref: meetingRef(m),
  id: m.id,
  person,
  project,
  title: m.title,
  startsAt: m.startsAt,
  timezone: m.timezone,
  minutes: m.minutes,
  link: m.link,
  status: m.status,
});

export const resourceData = (r: Resource, project: string | null) => ({ ref: resourceRef(r), id: r.id, title: r.title, location: r.location, project });

const DIRECTION = { in: '← them', out: '→ you', note: '· note' } as const;

export function meetingRow(m: Meeting, who: Person | undefined, today: string): Span[] {
  return [
    s(meetingRef(m), 'muted'),
    s(bothTimes(m.startsAt, today, m.timezone ?? who?.timezone)),
    s(m.title),
    s(`@${who?.handle ?? '?'}`, 'muted'),
    s(m.status, m.status === 'confirmed' || m.status === 'held' ? 'done' : m.status === 'proposed' ? 'today' : 'dim'),
    ...(m.link ? [s('link', 'accent', { href: m.link })] : []),
  ];
}

// ---- log ----

const LOG_USAGE = 'log @ravi "accepted, offered Saturday" dir:in via:linkedin [at:"yesterday 9pm"] [text:"..."] [+client/project]';

export const log: Command = {
  name: 'log',
  usage: `${LOG_USAGE} | log rm n1`,
  summary: 'Add a message, call or note to a person’s timeline',
  async run(k, p) {
    if (p.words[0] === 'rm') {
      const n = numberedRef(p.words[1], 'n', 'Example: log rm n3');
      const [found] = await interactionsFor(k, [eq(t.interactions.refNo, n)]);
      if (!found) throw new KeelError(`No entry n${n}.`);
      const at = k.iso();
      await k.batch([k.db.update(t.interactions).set({ deletedAt: at, updatedAt: at }).where(eq(t.interactions.id, found.id)), k.event('interaction', found.id, 'removed')]);
      return [ok(`n${n} removed.`), data({ removed: `n${n}` })];
    }

    const handle = onePerson(p, `Example: ${LOG_USAGE}`);
    const summary = p.words.join(' ').trim();
    if (!summary) throw new KeelError('What happened?', `Example: ${LOG_USAGE}`);
    const direction = (p.kv.dir ?? 'note').toLowerCase();
    if (direction !== 'in' && direction !== 'out' && direction !== 'note') throw new KeelError(`Unknown direction "${p.kv.dir}".`, 'Use dir:in (from them), dir:out (from you) or dir:note.');
    const channel = (p.kv.via ?? 'other').toLowerCase();
    if (!(CHANNELS as readonly string[]).includes(channel)) throw new KeelError(`Unknown channel "${p.kv.via}".`, `Use one of: ${CHANNELS.join(', ')}`);
    const who = await k.person(handle);
    const at = p.kv.at ? parseWhen(p.kv.at, k.now(), { zone: p.kv.tz ? parseZone(p.kv.tz) : null, forward: false, needTime: false }) : k.iso();
    if (at > new Date(k.now().getTime() + 60_000).toISOString()) throw new KeelError('The timeline records what already happened.', 'For a plan use: meet, or owe with remind:');
    const project = who.queries.length ? (p.projects[0] ? await k.projectByPath(p.projects[0]) : null) : await personProject(k, p, who.id);
    const body = (await longText(p, 'text')) ?? null;
    const id = k.newId();
    const refNo = await k.nextRef(t.interactions);

    const stage: Stage = direction === 'in' ? 'replied' : direction === 'out' ? 'contacted' : 'new';
    const link = project ? await linkQueries(k, who.id, project.project.id, stage) : null;

    // A reply makes "only if they stay silent" follow-ups moot. Only ones that existed when it arrived.
    const moot =
      direction === 'in'
        ? (await k.commitmentViews([eq(t.commitments.personId, who.id), eq(t.commitments.status, 'open'), eq(t.commitments.unlessReply, true)])).filter((v) => v.c.createdAt <= at)
        : [];
    const now = k.iso();
    await k.batch([
      ...who.queries,
      k.db.insert(t.interactions).values({ id, ...k.stamps(), refNo, personId: who.id, projectId: project?.project.id ?? null, at, channel, direction, summary, body }),
      k.event('interaction', id, 'created', { direction, channel }),
      ...(link?.queries ?? []),
      ...moot.flatMap((v) => [
        ...k.guarded(
          k.db
            .update(t.commitments)
            .set({ status: 'dropped', closedAt: now, updatedAt: now })
            .where(and(eq(t.commitments.id, v.c.id), eq(t.commitments.status, 'open'))),
        ),
        k.event('commitment', v.c.id, 'dropped', { because: `n${refNo} replied` }),
      ]),
    ]);

    const [saved] = await interactionsFor(k, [eq(t.interactions.id, id)]);
    return [
      ok([s(`n${refNo}`, 'default', { bold: true }), s(` @${handle} ${DIRECTION[direction]} via ${channel} · ${formatWhen(at, k.today())}`), ...(project ? [s(' · '), projectSpan(project)] : [s(' · no project', 'dim')])]),
      ...(link ? [hint(`Stage in ${project!.path}: ${link.stage}`)] : []),
      ...moot.map((v) => warn(`c${v.c.refNo} dropped, since they replied: ${v.c.title}. Undo with: set c${v.c.refNo} status:open`)),
      data({ ...interactionData(saved!, handle, project?.path ?? null), stage: link?.stage ?? null, dropped: moot.map((v) => `c${v.c.refNo}`) }),
    ];
  },
};

// ---- who ----

export const who: Command = {
  name: 'who',
  usage: 'who [+client[/project]]',
  summary: 'People you are in touch with: stage, last contact, what’s next',
  async run(k, p) {
    const scope = p.projects[0];
    const rows = (await contacts(k, scope)).filter((c) => c.project || c.lastAt || c.nextAction || c.nextMeeting);
    if (rows.length === 0) return [hint('Nobody yet. Add one with: log @name "what happened" +client/project'), data({ people: [] })];
    const today = k.today();
    const next = (c: Contact): Span => {
      if (c.nextMeeting) return s(`${meetingRef(c.nextMeeting)} ${formatWhen(c.nextMeeting.startsAt, today)}`);
      if (c.nextAction) return s(`c${c.nextAction.c.refNo} ${describeDue(c.nextAction.c.dueOn, today).text}`, describeDue(c.nextAction.c.dueOn, today).tone);
      return c.quiet ? s('going quiet', 'late') : s('nothing planned', 'dim');
    };
    return [
      heading(`PEOPLE · ${new Set(rows.map((c) => c.person.id)).size}${scope ? ` · +${scope}` : ''}`),
      table(
        rows.map((c) => [
          s(`@${c.person.handle}`, 'accent'),
          s(c.person.name),
          c.project ? projectSpan(c.project) : s('-', 'dim'),
          s(c.stage ?? '-', 'muted'),
          s(c.lastAt ? (c.quietDays === 0 ? 'today' : `${c.quietDays}d ago`) : 'never', 'muted'),
          next(c),
        ]),
      ),
      data({
        people: rows.map((c) => ({
          handle: c.person.handle,
          name: c.person.name,
          project: c.project?.path ?? null,
          stage: c.stage,
          lastContactAt: c.lastAt,
          quietDays: c.quietDays,
          quiet: c.quiet,
          nextMeeting: c.nextMeeting ? meetingRef(c.nextMeeting) : null,
          nextAction: c.nextAction ? `c${c.nextAction.c.refNo}` : null,
        })),
      }),
    ];
  },
};

// ---- one person: profile, timeline, resources, plans ----

export async function showPerson(k: Store, handle: string): Promise<Block[]> {
  const person = await k.personByHandle(handle);
  const today = k.today();
  const projects = new Map((await k.listProjects(true)).map((pv) => [pv.project.id, pv]));
  const links = (await linksOf(k, person.id)).filter((l) => projects.has(l.projectId));
  const timeline = await interactionsFor(k, [eq(t.interactions.personId, person.id)]);
  const meetings = await meetingsFor(k, [eq(t.meetings.personId, person.id)]);
  const resources = new Map((await allResources(k)).map((r) => [r.id, r]));
  const shares = (await allShares(k, [eq(t.shares.personId, person.id)])).filter((x) => resources.has(x.resourceId));
  const open = await k.commitmentViews([eq(t.commitments.personId, person.id), eq(t.commitments.status, 'open')]);

  const facts: Array<[string, Span]> = [];
  const add = (label: string, value: string | null, href?: string) => value && facts.push([label, href ? s(value, 'accent', { href }) : s(value)]);
  add('role', [person.role, person.org].filter(Boolean).join(', ') || null);
  add('location', person.location);
  add('their time', person.timezone ? `${formatWhen(k.iso(), today, person.timezone)} (${person.timezone})` : null);
  add('email', person.email);
  add('link', person.url, person.url ?? undefined);

  const out: Block[] = [line([s(`@${person.handle}  `, 'accent'), s(person.name, 'default', { bold: true })])];
  if (facts.length) out.push(table(facts.map(([label, value]) => [s(label, 'muted'), value])));
  if (links.length) out.push(blank(), heading('PROJECTS', 'muted'), table(links.map((l) => [projectSpan(projects.get(l.projectId)!), s(l.stage)])));

  const upcoming = meetings.filter(isUpcoming);
  if (upcoming.length) out.push(blank(), heading('MEETINGS', 'accent'), table(upcoming.map((m) => meetingRow(m, person, today))));

  if (open.length) {
    out.push(blank(), heading('NEXT ACTIONS', 'accent'));
    for (const v of open) {
      out.push(
        table([[s(`c${v.c.refNo}`, 'muted', { ref: `c${v.c.refNo}` }), s(v.c.title), s(v.c.remindAt ? formatWhen(v.c.remindAt, today) : formatDay(v.c.dueOn, today), describeDue(v.c.dueOn, today).tone), ...(v.c.unlessReply ? [s('only if no reply', 'muted')] : [])]]),
      );
      if (v.c.draft) out.push(...v.c.draft.split('\n').map((text) => line([s('│ ', 'muted'), s(text)], 4)));
    }
  }

  out.push(blank(), heading(`TIMELINE · ${timeline.length}`));
  if (timeline.length === 0) out.push(hint(`Nothing yet. Add with: log @${person.handle} "what happened" dir:out via:linkedin`));
  for (const i of timeline) {
    const pv = i.projectId ? projects.get(i.projectId) : undefined;
    out.push(table([[s(interactionRef(i), 'muted'), s(formatWhen(i.at, today), 'muted'), s(DIRECTION[i.direction], i.direction === 'in' ? 'wait' : 'muted'), s(i.channel, 'muted'), s(i.summary), ...(pv && links.length > 1 ? [projectSpan(pv)] : [])]]));
    if (i.body) out.push(...i.body.split('\n').map((text) => line([s('│ ', 'muted'), s(text)], 4)));
  }

  const past = meetings.filter((m) => !isUpcoming(m));
  if (past.length) out.push(blank(), heading('PAST MEETINGS', 'muted'), table(past.map((m) => meetingRow(m, person, today))));

  if (shares.length) {
    out.push(
      blank(),
      heading('SHARED WITH THEM', 'muted'),
      table(shares.map((x) => {
        const r = resources.get(x.resourceId)!;
        return [s(resourceRef(r), 'muted'), s(r.title), s(formatDay(localDay(x.sharedAt), today), 'muted'), ...(r.location ? [s(r.location, 'dim')] : [])];
      })),
    );
  }

  const path = (id: string | null) => (id ? (projects.get(id)?.path ?? null) : null);
  out.push(
    data({
      handle: person.handle,
      name: person.name,
      role: person.role,
      org: person.org,
      location: person.location,
      timezone: person.timezone,
      email: person.email,
      url: person.url,
      projects: links.map((l) => ({ project: path(l.projectId), stage: l.stage })),
      meetings: meetings.map((m) => meetingData(m, person.handle, path(m.projectId))),
      actions: open.map(commitmentData),
      timeline: timeline.map((i) => interactionData(i, person.handle, path(i.projectId))),
      shared: shares.map((x) => ({ ...resourceData(resources.get(x.resourceId)!, path(resources.get(x.resourceId)!.projectId)), sharedAt: x.sharedAt })),
    }),
  );
  return out;
}

/** `person set @ravi name:"Ravi Kumar" role:CEO tz:central stage:accepted +acme/website` */
export async function setPerson(k: Store, p: Parsed): Promise<Block[]> {
  const usage = 'Example: person set @ravi name:"Ravi Kumar" role:"CEO" org:"Acme" tz:America/Chicago +client/project';
  const handle = onePerson(p, usage);
  const who = await k.person(handle);
  const changes: Partial<typeof t.people.$inferInsert> = {};
  // An empty value (email:) clears the field.
  for (const key of ['role', 'org', 'location', 'email', 'url'] as const) if (p.kv[key] !== undefined) changes[key] = p.kv[key]!.trim() || null;
  if (p.kv.name?.trim()) changes.name = p.kv.name.trim();
  if (p.kv.tz !== undefined) changes.timezone = p.kv.tz ? parseZone(p.kv.tz) : null;
  const stage = p.kv.stage?.toLowerCase() as Stage | undefined;
  if (stage && !STAGES.includes(stage)) throw new KeelError(`Unknown stage "${p.kv.stage}".`, `Use one of: ${STAGES.join(', ')}`);
  const project = p.projects[0] ? await k.projectByPath(p.projects[0]) : stage ? await personProject(k, p, who.id) : null;
  if (stage && !project) throw new KeelError('Which project is the stage for?', 'Add +client/project.');
  const link = project ? await linkQueries(k, who.id, project.project.id, stage ?? 'new', Boolean(stage)) : null;
  if (!who.queries.length && Object.keys(changes).length === 0 && !link) throw new KeelError('Nothing to change.', usage);
  await k.batch([
    ...who.queries,
    ...(Object.keys(changes).length ? [k.db.update(t.people).set({ ...changes, updatedAt: k.iso() }).where(eq(t.people.id, who.id))] : []),
    ...(link?.queries ?? []),
    k.event('person', who.id, 'updated', { ...changes, ...(link ? { project: project!.path, stage: link.stage } : {}) }),
  ]);
  return showPerson(k, handle);
}

// ---- resources and sharing ----

export const res: Command = {
  name: 'res',
  usage: 'res add "Demo video" link:<url or path> [+client/project] | res ls [+client] | res set r1 [name:"..."] [link:...] | res rm r1',
  summary: 'Files and links you build and share',
  async run(k, p) {
    const sub = p.words[0] ?? 'ls';
    const projects = new Map((await k.listProjects(true)).map((pv) => [pv.project.id, pv]));
    const path = (id: string | null) => (id ? (projects.get(id)?.path ?? null) : null);

    if (sub === 'add') {
      const title = p.words.slice(1).join(' ').trim();
      if (!title) throw new KeelError('What is it called?', 'Example: res add "Demo video" link:~/demo.mp4 +client/project');
      const project = await k.projectFromArgs(p);
      const id = k.newId();
      const refNo = await k.nextRef(t.resources);
      await k.batch([
        k.db.insert(t.resources).values({ id, ...k.stamps(), refNo, title, location: p.kv.link ?? null, projectId: project?.project.id ?? null }),
        k.event('resource', id, 'created'),
      ]);
      const saved = await resourceByRef(k, refNo);
      return [
        ok([s(`r${refNo}`, 'default', { bold: true }), s(` ${title}`), ...(project ? [s(' · '), projectSpan(project)] : [s(' · no project', 'dim')])]),
        hint(`Record who got it: share r${refNo} @name`),
        data(resourceData(saved, path(saved.projectId))),
      ];
    }

    if (sub === 'ls') {
      const all = (await allResources(k)).filter((r) => inScope(path(r.projectId) ?? undefined, p.projects[0]));
      if (all.length === 0) return [hint('No resources. Add one with: res add "Title" link:<url or path>'), data({ resources: [] })];
      const people = await peopleById(k);
      const shares = await allShares(k);
      const names = (id: string) => [...new Set(shares.filter((x) => x.resourceId === id).map((x) => `@${people.get(x.personId)?.handle ?? '?'}`))];
      return [
        heading(`RESOURCES · ${all.length}`),
        table(all.map((r) => [s(resourceRef(r), 'muted'), s(r.title), s(path(r.projectId) ?? '-', 'muted'), s(names(r.id).join(' ') || 'not shared', names(r.id).length ? 'accent' : 'dim'), ...(r.location ? [s(r.location, 'dim')] : [])])),
        data({ resources: all.map((r) => ({ ...resourceData(r, path(r.projectId)), sharedWith: names(r.id).map((n) => n.slice(1)) })) }),
      ];
    }

    if (sub === 'set' || sub === 'rm') {
      const r = await resourceByRef(k, numberedRef(p.words[1], 'r', `Example: res ${sub} r1`));
      const at = k.iso();
      if (sub === 'rm') {
        await k.batch([
          k.db.update(t.resources).set({ deletedAt: at, updatedAt: at }).where(eq(t.resources.id, r.id)),
          k.db.update(t.shares).set({ deletedAt: at, updatedAt: at }).where(and(eq(t.shares.resourceId, r.id), isNull(t.shares.deletedAt))),
          k.event('resource', r.id, 'removed'),
        ]);
        return [ok(`r${r.refNo} removed. The file or link itself is untouched.`), data({ removed: resourceRef(r) })];
      }
      const changes: Partial<typeof t.resources.$inferInsert> = {};
      if (p.kv.name?.trim()) changes.title = p.kv.name.trim();
      if (p.kv.link !== undefined) changes.location = p.kv.link || null;
      if (p.projects[0]) changes.projectId = (await k.projectByPath(p.projects[0])).project.id;
      if (Object.keys(changes).length === 0) throw new KeelError('Nothing to change.', 'Example: res set r1 link:https://...');
      await k.batch([k.db.update(t.resources).set({ ...changes, updatedAt: at }).where(eq(t.resources.id, r.id)), k.event('resource', r.id, 'updated', changes)]);
      const saved = await resourceByRef(k, r.refNo);
      return [ok(`r${r.refNo} updated.`), data(resourceData(saved, path(saved.projectId)))];
    }

    throw new KeelError(`Unknown "res ${sub}".`, 'Try: res add, res ls, res set, res rm');
  },
};

export const share: Command = {
  name: 'share',
  usage: 'share <r1> @ravi [at:"yesterday"] [via:linkedin]',
  summary: 'Record that you sent a resource to someone',
  async run(k, p) {
    const usage = 'Example: share r1 @ravi via:linkedin';
    const r = await resourceByRef(k, numberedRef(p.words[0], 'r', usage));
    const handle = onePerson(p, usage);
    const person = await k.person(handle);
    const at = p.kv.at ? parseWhen(p.kv.at, k.now(), { forward: false, needTime: false }) : k.iso();
    const channel = (p.kv.via ?? 'other').toLowerCase();
    if (!(CHANNELS as readonly string[]).includes(channel)) throw new KeelError(`Unknown channel "${p.kv.via}".`, `Use one of: ${CHANNELS.join(', ')}`);
    const project = r.projectId ? await k.projectById(r.projectId) : null;
    const link = project ? await linkQueries(k, person.id, project.project.id, 'contacted') : null;
    const id = k.newId();
    const interactionId = k.newId();
    const refNo = await k.nextRef(t.interactions);
    await k.batch([
      ...person.queries,
      k.db.insert(t.shares).values({ id, ...k.stamps(), resourceId: r.id, personId: person.id, sharedAt: at }),
      // The share shows on the timeline too.
      k.db.insert(t.interactions).values({ id: interactionId, ...k.stamps(), refNo, personId: person.id, projectId: r.projectId, at, channel, direction: 'out', summary: `Shared ${resourceRef(r)} ${r.title}` }),
      ...(link?.queries ?? []),
      k.event('resource', r.id, 'shared', { with: handle }),
    ]);
    return [ok([s(`r${r.refNo} ${r.title}`), s(' shared with '), s(`@${handle}`, 'accent'), s(` · n${refNo}`, 'muted')]), data({ resource: resourceRef(r), person: handle, sharedAt: at, interaction: `n${refNo}` })];
  },
};

// ---- meetings ----

const MEET_USAGE = 'meet @ravi "Intro call" at:"sat 9am" [tz:central] [for:20] [link:<url>] [+client/project]';
const STATUS_WORDS: Record<string, Meeting['status']> = { confirm: 'confirmed', held: 'held', missed: 'missed', cancel: 'cancelled' };

function minutesOf(input: string | undefined, fallback: number): number {
  if (input === undefined) return fallback;
  const n = Number(input.replace(/m(in)?$/i, ''));
  if (!Number.isInteger(n) || n < 5 || n > 600) throw new KeelError(`"${input}" isn't a length in minutes.`, 'Example: for:20');
  return n;
}

export const meet: Command = {
  name: 'meet',
  usage: `${MEET_USAGE} | meet ls [+client] [--all] | meet confirm|held|missed|cancel m1 | meet set m1 [at:"..."] [tz:...] [for:30] [link:...] [name:"..."]`,
  summary: 'Plan a meeting with someone, in both time zones',
  async run(k, p) {
    const sub = p.words[0]?.toLowerCase() ?? (p.people.length ? 'new' : 'ls');
    const today = k.today();
    const projects = new Map((await k.listProjects(true)).map((pv) => [pv.project.id, pv]));
    const path = (id: string | null) => (id ? (projects.get(id)?.path ?? null) : null);

    if (sub === 'ls') {
      const people = await peopleById(k);
      const rows = (await meetingsFor(k)).filter((m) => (p.flags.has('all') || isUpcoming(m)) && inScope(path(m.projectId) ?? undefined, p.projects[0]));
      const result = data({ meetings: rows.map((m) => meetingData(m, people.get(m.personId)?.handle ?? '?', path(m.projectId))) });
      if (rows.length === 0) return [hint(`No meetings planned. Example: ${MEET_USAGE}`), result];
      return [heading(`MEETINGS · ${rows.length}`), table(rows.map((m) => meetingRow(m, people.get(m.personId), today))), result];
    }

    if (STATUS_WORDS[sub] || sub === 'set') {
      const m = await meetingByRef(k, numberedRef(p.words[1], 'm', `Example: meet ${sub} m1`));
      const person = (await peopleById(k)).get(m.personId)!;
      const changes: Partial<typeof t.meetings.$inferInsert> = {};
      if (sub !== 'set') changes.status = STATUS_WORDS[sub]!;
      if (p.kv.at) changes.startsAt = parseWhen(p.kv.at, k.now(), { zone: p.kv.tz ? parseZone(p.kv.tz) : (m.timezone ?? person.timezone), forward: true, needTime: true });
      if (p.kv.tz) changes.timezone = parseZone(p.kv.tz);
      if (p.kv.for !== undefined) changes.minutes = minutesOf(p.kv.for, m.minutes);
      if (p.kv.link !== undefined) changes.link = p.kv.link || null;
      if (p.kv.name?.trim()) changes.title = p.kv.name.trim();
      if (Object.keys(changes).length === 0) throw new KeelError('Nothing to change.', 'Example: meet set m1 at:"sat 10am" link:https://...');
      const link = m.projectId && changes.status === 'held' ? await linkQueries(k, m.personId, m.projectId, 'met') : null;
      const at = k.iso();
      await k.batch([k.db.update(t.meetings).set({ ...changes, updatedAt: at }).where(eq(t.meetings.id, m.id)), ...(link?.queries ?? []), k.event('meeting', m.id, changes.status ?? 'updated', changes)]);
      const saved = await meetingByRef(k, m.refNo);
      return [
        ok('Meeting updated.'),
        table([meetingRow(saved, person, today)]),
        ...(changes.status === 'held' ? [hint(`Write down what was said: log @${person.handle} "..." via:meeting`)] : []),
        hint('Refresh your calendar file with: ics out:<path>'),
        data(meetingData(saved, person.handle, path(saved.projectId))),
      ];
    }

    // New meeting: `meet @ravi "title" at:...`
    const handle = onePerson(p, `Example: ${MEET_USAGE}`);
    if (!p.kv.at) throw new KeelError('When? Add at:"day time".', `Example: ${MEET_USAGE}`);
    const person = await k.person(handle);
    const known = person.queries.length ? null : await k.personByHandle(handle);
    const zone = p.kv.tz ? parseZone(p.kv.tz) : null;
    // Without tz: the time is yours; their saved zone is only used to show theirs beside it.
    const startsAt = parseWhen(p.kv.at, k.now(), { zone, forward: true, needTime: true });
    if (startsAt < k.iso()) throw new KeelError('That time has passed.', 'For something that happened use: log @name "..." via:meeting');
    const project = known ? await personProject(k, p, person.id) : p.projects[0] ? await k.projectByPath(p.projects[0]) : null;
    const title = p.words.join(' ').trim() || `Meeting with ${known?.name ?? person.name}`;
    const status = p.flags.has('confirmed') ? 'confirmed' : 'proposed';
    const link = project ? await linkQueries(k, person.id, project.project.id, 'meeting') : null;
    const id = k.newId();
    const refNo = await k.nextRef(t.meetings);
    await k.batch([
      ...person.queries,
      k.db.insert(t.meetings).values({ id, ...k.stamps(), refNo, personId: person.id, projectId: project?.project.id ?? null, title, startsAt, timezone: zone ?? known?.timezone ?? null, minutes: minutesOf(p.kv.for, 30), link: p.kv.link ?? null, status }),
      ...(link?.queries ?? []),
      k.event('meeting', id, 'created', { startsAt, status }),
    ]);
    const saved = await meetingByRef(k, refNo);
    return [
      ok([s(`m${refNo}`, 'default', { bold: true }), s(` ${title} · ${bothTimes(startsAt, today, saved.timezone)} · ${status}`), ...(project ? [s(' · '), projectSpan(project)] : [])]),
      hint(`When they agree: meet confirm m${refNo}. For calendar alerts: ics out:~/keel.ics`),
      data(meetingData(saved, handle, path(saved.projectId))),
    ];
  },
};

// ---- calendar file ----

/** Upcoming meetings and timed follow-ups, plus recently cancelled ones so a re-import can mark them. */
async function calendarEvents(k: Store, p: Parsed): Promise<CalendarEvent[]> {
  const projects = new Map((await k.listProjects(true)).map((pv) => [pv.project.id, pv]));
  const people = await peopleById(k);
  const since = new Date(k.now().getTime() - 86_400_000).toISOString();
  const wanted = (personId: string, projectId: string | null) =>
    (!p.people.length || p.people.includes(people.get(personId)?.handle ?? '')) && inScope(projectId ? projects.get(projectId)?.path : undefined, p.projects[0]);

  const meetings = (await meetingsFor(k))
    .filter((m) => m.startsAt >= since && wanted(m.personId, m.projectId))
    .map((m): CalendarEvent => {
      const who = people.get(m.personId);
      return {
        uid: `keel-${m.id}@keel`,
        start: m.startsAt,
        minutes: m.minutes,
        summary: `${m.title} · ${who?.name ?? ''}${m.status === 'proposed' ? ' (not confirmed)' : ''}`,
        description: [m.link ? `Join: ${m.link}` : null, who ? `Brief: keel person @${who.handle}` : null].filter(Boolean).join('\n'),
        url: m.link ?? undefined,
        alerts: [60, 10],
        updatedAt: m.updatedAt,
        cancelled: m.status === 'cancelled',
      };
    });

  const actions: CommitmentView[] = (await k.commitmentViews()).filter((v) => v.c.remindAt && v.c.remindAt >= since && wanted(v.c.personId, v.c.projectId));
  return [
    ...meetings,
    ...actions.map((v): CalendarEvent => ({
      uid: `keel-${v.c.id}@keel`,
      start: v.c.remindAt!,
      minutes: 15,
      summary: `c${v.c.refNo} ${v.c.title}${v.c.unlessReply ? ' (only if no reply)' : ''}`,
      description: [v.c.draft ? `Draft:\n${v.c.draft}` : null, v.c.unlessReply ? 'Check for a reply before sending.' : null].filter(Boolean).join('\n\n'),
      alerts: [0],
      updatedAt: v.c.updatedAt,
      cancelled: v.c.status !== 'open',
    })),
  ].sort((a, b) => a.start.localeCompare(b.start));
}

export const ics: Command = {
  name: 'ics',
  usage: 'ics [@who] [+client] [out:<file.ics>]',
  summary: 'Calendar file with alerts for meetings and timed follow-ups',
  async run(k, p) {
    const events = await calendarEvents(k, p);
    const text = calendar(events, k.iso());
    if (!p.kv.out) return [{ kind: 'raw', text: text.trimEnd() }, data({ events: events.length, calendar: text })];
    const file = expandHome(p.kv.out);
    if (!file.toLowerCase().endsWith('.ics')) throw new KeelError('The file name must end in .ics.');
    try {
      await writeFile(file, text, { mode: 0o600 });
    } catch {
      throw new KeelError(`Can't write ${file}.`);
    }
    const live = events.filter((e) => !e.cancelled);
    const gone = events.filter((e) => e.cancelled);
    return [
      ok(`${live.length} event${live.length === 1 ? '' : 's'} written to ${file}`),
      ...(live.length ? [table(live.map((e) => [s(formatWhen(e.start, k.today()), 'muted'), s(e.summary)]))] : []),
      ...gone.map((e) => warn(`Cancelled: ${e.summary}. If your calendar still shows it, delete it there.`)),
      hint('Open the file to import it into your calendar.'),
      data({ file, events: live.length, cancelled: gone.length }),
    ];
  },
};
