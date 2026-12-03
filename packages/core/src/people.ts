import { and, asc, desc, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import { dayDiff } from './dates';
import * as t from './db/schema';
import { KeelError } from './errors';
import type { Parsed } from './parse';
import { isSelf, SELF } from './self';
import type { CommitmentView, ProjectView, Store } from './store';
import { localDay } from './zones';

// Data for people, their timeline, resources and meetings (ADR 0006).

export type Person = typeof t.people.$inferSelect;
export type PersonProject = typeof t.personProjects.$inferSelect;
export type Interaction = typeof t.interactions.$inferSelect;
export type Resource = typeof t.resources.$inferSelect;
export type Share = typeof t.shares.$inferSelect;
export type Meeting = typeof t.meetings.$inferSelect;
export type Stage = (typeof t.STAGES)[number];
export const STAGES = t.STAGES;

export const CHANNELS = ['linkedin', 'email', 'call', 'meeting', 'whatsapp', 'slack', 'sms', 'other'] as const;
export const QUIET_DAYS = 7;

export const interactionRef = (i: Interaction) => `n${i.refNo}`;
export const resourceRef = (r: Resource) => `r${r.refNo}`;
export const meetingRef = (m: Meeting) => `m${m.refNo}`;

export function numberedRef(text: string | undefined, letter: 'n' | 'r' | 'm', usage: string): number {
  const found = new RegExp(`^${letter}(\\d+)$`, 'i').exec(text ?? '');
  if (!found) throw new KeelError('Which one?', usage);
  return Number(found[1]);
}

/** The one @person a command is about. @me is never a contact. */
export function onePerson(p: Parsed, usage: string): string {
  if (p.people.length !== 1) throw new KeelError(p.people.length ? 'One person at a time.' : 'Who? Add @name.', usage);
  if (isSelf(p.people[0]!)) throw new KeelError(`@${SELF} is you.`, 'Name the other person.');
  return p.people[0]!;
}

export async function linksOf(k: Store, personId: string): Promise<PersonProject[]> {
  return k.db.select().from(t.personProjects).where(and(eq(t.personProjects.personId, personId), isNull(t.personProjects.deletedAt)));
}

/**
 * The project something with a person belongs to: the one named, else the person's only project,
 * else none. The project you happen to be working in is never assumed, so nothing gets misfiled.
 */
export async function personProject(k: Store, p: Parsed, personId: string): Promise<ProjectView | null> {
  if (p.projects[0]) return k.projectByPath(p.projects[0]);
  const links = await linksOf(k, personId);
  return links.length === 1 ? k.projectById(links[0]!.projectId) : null;
}

const rank = (stage: Stage) => STAGES.indexOf(stage);

/** Links a person to a project and moves the stage forward. It never moves back unless `force`. */
export async function linkQueries(k: Store, personId: string, projectId: string, stage: Stage = 'new', force = false) {
  const id = `${personId}:${projectId}`;
  const [found] = await k.db.select().from(t.personProjects).where(eq(t.personProjects.id, id));
  const current = found && !found.deletedAt ? found.stage : null;
  const next = current && !force && (current === 'closed' || rank(stage) <= rank(current)) ? current : stage;
  if (current === next) return { stage: next, queries: [] };
  const at = k.iso();
  return {
    stage: next,
    queries: [
      k.db
        .insert(t.personProjects)
        .values({ id, ...k.stamps(), personId, projectId, stage: next })
        .onConflictDoUpdate({ target: t.personProjects.id, set: { stage: next, deletedAt: null, updatedAt: at } }),
    ],
  };
}

export function interactionsFor(k: Store, where: SQL[] = []): Promise<Interaction[]> {
  return k.db.select().from(t.interactions).where(and(isNull(t.interactions.deletedAt), ...where)).orderBy(asc(t.interactions.at), asc(t.interactions.refNo));
}

export function meetingsFor(k: Store, where: SQL[] = []): Promise<Meeting[]> {
  return k.db.select().from(t.meetings).where(and(isNull(t.meetings.deletedAt), ...where)).orderBy(asc(t.meetings.startsAt), asc(t.meetings.refNo));
}

export const isUpcoming = (m: Meeting) => m.status === 'proposed' || m.status === 'confirmed';

export async function meetingByRef(k: Store, n: number): Promise<Meeting> {
  const [found] = await meetingsFor(k, [eq(t.meetings.refNo, n)]);
  if (!found) throw new KeelError(`No meeting m${n}.`, 'List them with: meet ls');
  return found;
}

export function allResources(k: Store): Promise<Resource[]> {
  return k.db.select().from(t.resources).where(isNull(t.resources.deletedAt)).orderBy(asc(t.resources.refNo));
}

export async function resourceByRef(k: Store, n: number): Promise<Resource> {
  const found = (await allResources(k)).find((r) => r.refNo === n);
  if (!found) throw new KeelError(`No resource r${n}.`, 'List them with: res ls');
  return found;
}

export function allShares(k: Store, where: SQL[] = []): Promise<Share[]> {
  return k.db.select().from(t.shares).where(and(isNull(t.shares.deletedAt), ...where)).orderBy(desc(t.shares.sharedAt));
}

/** Names for ids, including people who were later removed. */
export async function peopleById(k: Store): Promise<Map<string, Person>> {
  return new Map((await k.db.select().from(t.people)).map((x) => [x.id, x]));
}

export function inScope(path: string | undefined, scope: string | undefined): boolean {
  if (!scope) return true;
  if (!path) return false;
  return scope.includes('/') ? path === scope : path.startsWith(`${scope}/`);
}

export interface Contact {
  person: Person;
  project: ProjectView | null;
  stage: Stage | null;
  lastAt: string | null;
  quietDays: number | null;
  nextMeeting: Meeting | null;
  nextAction: CommitmentView | null;
  /** No contact for a week, and nothing planned. */
  quiet: boolean;
}

/** One row per person and project, plus people who have only commitments in scope. */
export async function contacts(k: Store, scope?: string): Promise<Contact[]> {
  const [people, projects, links, interactions, meetings, open] = [
    await k.listPeople(),
    await k.listProjects(),
    await k.db.select().from(t.personProjects).where(isNull(t.personProjects.deletedAt)),
    await interactionsFor(k),
    await meetingsFor(k, [inArray(t.meetings.status, ['proposed', 'confirmed'])]),
    await k.commitmentViews([eq(t.commitments.status, 'open')]),
  ];
  const byProject = new Map(projects.map((pv) => [pv.project.id, pv]));
  const today = k.today();
  const nowIso = k.iso();
  const out: Contact[] = [];
  for (const person of people) {
    if (isSelf(person.handle)) continue;
    const own = links.filter((l) => l.personId === person.id && byProject.has(l.projectId));
    const rows: Array<{ project: ProjectView | null; stage: Stage | null }> = own.map((l) => ({ project: byProject.get(l.projectId)!, stage: l.stage }));
    for (const v of open.filter((c) => c.c.personId === person.id && c.c.projectId && byProject.has(c.c.projectId))) {
      if (!rows.some((r) => r.project?.project.id === v.c.projectId)) rows.push({ project: byProject.get(v.c.projectId!)!, stage: null });
    }
    if (rows.length === 0) rows.push({ project: null, stage: null });
    for (const row of rows) {
      if (!inScope(row.project?.path, scope)) continue;
      const id = row.project?.project.id ?? null;
      // With one project, everything about the person belongs to it, including what was filed nowhere.
      const mine = <T extends { projectId: string | null }>(x: T) => rows.length === 1 || x.projectId === id || x.projectId === null;
      const last = interactions.filter((i) => i.personId === person.id && i.direction !== 'note' && mine(i)).at(-1) ?? null;
      const nextMeeting = meetings.find((m) => m.personId === person.id && m.startsAt >= nowIso && mine(m)) ?? null;
      const nextAction = open.find((v) => v.c.personId === person.id && mine(v.c)) ?? null;
      const quietDays = last ? dayDiff(localDay(last.at), today) : null;
      out.push({
        person,
        ...row,
        lastAt: last?.at ?? null,
        quietDays,
        nextMeeting,
        nextAction,
        quiet: quietDays !== null && quietDays >= QUIET_DAYS && row.stage !== 'closed' && !nextMeeting && !nextAction,
      });
    }
  }
  return out;
}
