import { data, hint, ok, s, type Span } from '../blocks';
import { formatDay, parseDue } from '../dates';
import { linkQueries } from '../people';
import { formatWhen, localDay, parseWhen, parseZone } from '../zones';
import { longText } from './people';
import * as t from '../db/schema';
import { KeelError } from '../errors';
import type { Parsed } from '../parse';
import type { ProjectView, Store } from '../store';
import { SELF, isSelf, whoPhrase } from '../self';
import { commitmentData, inboxData, parseSource, projectSpan, type Command, type Source } from './shared';

export type Direction = 'owe' | 'wait';

export interface CommitmentInput {
  title: string;
  handle: string;
  dueOn: string;
  project: ProjectView | null;
  source: Source;
  sourceRef: string | null;
  tags: string[];
  /** ADR 0006: a reminder instant, and whether their reply makes this moot. */
  remindAt?: string | null;
  unlessReply?: boolean;
  draft?: string | null;
}

/** `remind:"fri 7:30pm"` as an instant, in your zone unless tz: is given. */
export function readRemind(k: Store, p: Parsed): string | null {
  if (!p.kv.remind) return null;
  const at = parseWhen(p.kv.remind, k.now(), { zone: p.kv.tz ? parseZone(p.kv.tz) : null, forward: true, needTime: true });
  if (at < k.iso()) throw new KeelError('That reminder time has passed.');
  return at;
}

/** Validates owe/wait input. Shared by owe, wait, meeting, triage and the live preview. */
export async function readCommitment(k: Store, p: Parsed, direction: Direction): Promise<CommitmentInput> {
  const title = p.words.join(' ').trim();
  const example = `${direction} send pricing deck @ravi due:thu`;
  if (!title) throw new KeelError('What is the promise?', `Example: ${example}`);
  if (p.people.length === 0) throw new KeelError(direction === 'owe' ? 'Who do you owe it to? Add @name.' : 'Who owes it to you? Add @name.', `Example: ${example}`);
  if (p.people.length > 1) throw new KeelError('One person per commitment.', 'Split it into one commitment per person.');
  if (direction === 'wait' && isSelf(p.people[0]!)) throw new KeelError("You can't wait on yourself.", `For something you'll do yourself: owe <what> @${SELF} due:<when>`);
  const remindAt = readRemind(k, p);
  if (!p.kv.due && !remindAt) throw new KeelError('When is it due? Add due:<when>.', 'Examples: due:thu, due:tomorrow, due:+3d, due:2026-10-20');
  const dueOn = p.kv.due ? parseDue(p.kv.due, k.now()) : localDay(remindAt!);
  if (!dueOn) throw new KeelError(`Can't read the date "${p.kv.due}".`, 'Examples: due:thu, due:tomorrow, due:+3d, due:2026-10-20');
  const project = await k.projectFromArgs(p);
  const { source, sourceRef } = parseSource(p.kv.from);
  const unlessReply = p.flags.has('unless-reply');
  if (unlessReply && (direction !== 'owe' || isSelf(p.people[0]!))) throw new KeelError('--unless-reply is for something you would send someone.', 'Example: owe follow up @ravi due:tue --unless-reply');
  return { title, handle: p.people[0]!, dueOn, project, source, sourceRef, tags: p.tags, remindAt, unlessReply };
}

type PersonCache = Map<string, { id: string; name: string }>;

/**
 * Builds the queries that create one commitment. Pass the same `people` cache when
 * creating several in one batch, so a new person is only inserted once.
 */
export async function commitmentQueries(
  k: Store,
  input: CommitmentInput,
  direction: Direction,
  refNo: number,
  people: PersonCache = new Map(),
  overrides: { source?: Source } = {},
) {
  const queries = [];
  let person = people.get(input.handle);
  if (!person) {
    const found = await k.person(input.handle);
    queries.push(...found.queries);
    person = { id: found.id, name: found.name };
    people.set(input.handle, person);
  }
  const id = k.newId();
  const source = overrides.source ?? input.source;
  queries.push(
    k.db.insert(t.commitments).values({
      id,
      ...k.stamps(),
      refNo,
      direction,
      title: input.title,
      personId: person.id,
      projectId: input.project?.project.id ?? null,
      dueOn: input.dueOn,
      source,
      sourceRef: input.sourceRef,
      tags: input.tags.length ? input.tags.join(' ') : null,
      remindAt: input.remindAt ?? null,
      draft: input.draft ?? null,
      unlessReply: input.unlessReply ?? false,
    }),
    k.event('commitment', id, 'created', { direction, dueOn: input.dueOn, source }),
  );
  return { queries, personName: person.name, ref: `c${refNo}` };
}

/** "c12 I owe Ravi · Thu 15 Oct · acme/website" */
export function createdLine(ref: string, direction: Direction, personName: string, input: CommitmentInput, today: string): Span[] {
  return [
    s(ref, 'default', { bold: true, ref }),
    s(` ${whoPhrase(direction, input.handle, personName)}`),
    s(` · ${formatDay(input.dueOn, today)}`),
    ...(input.project ? [s(' · '), projectSpan(input.project)] : [s(' · no project', 'dim')]),
  ];
}

function commitmentCommand(direction: Direction): Command {
  return {
    name: direction,
    usage: `${direction} <what> @who due:<when> [+client/project] [from:meeting|slack:<link>] [#tag]`,
    summary: direction === 'owe' ? 'New "I owe" commitment' : 'New "waiting on" commitment',
    async run(k, p) {
      const input = { ...(await readCommitment(k, p, direction)), draft: (await longText(p, 'draft')) ?? null };
      const refNo = await k.nextRef(t.commitments);
      const cache = new Map<string, { id: string; name: string }>();
      const created = await commitmentQueries(k, input, direction, refNo, cache);
      // Something owed to a person about a project puts them on that project (ADR 0006).
      const link = input.project && !isSelf(input.handle) ? await linkQueries(k, cache.get(input.handle)!.id, input.project.project.id) : null;
      await k.batch([...created.queries, ...(link?.queries ?? [])]);
      return [
        ok(createdLine(created.ref, direction, created.personName, input, k.today())),
        ...(input.remindAt ? [hint(`Reminder ${formatWhen(input.remindAt, k.today())}${input.unlessReply ? ', only if no reply' : ''}. For calendar alerts: ics out:~/keel.ics`)] : []),
        data(commitmentData(await k.commitmentByRef(refNo))),
      ];
    },
  };
}

export const owe = commitmentCommand('owe');
export const wait = commitmentCommand('wait');

export const inbox: Command = {
  name: 'in',
  usage: 'in <anything> [+client/project]',
  summary: 'Capture to the inbox, sort it later',
  async run(k, p) {
    const text = p.raw
      .filter((tok) => tok.quoted || !/^\+[\w-]+(\/[\w-]+)?$/.test(tok.text))
      .map((tok) => tok.text)
      .join(' ')
      .trim();
    if (!text) throw new KeelError('Nothing to capture.', 'Example: in ask Ravi about the phase 2 budget');
    const project = await k.projectFromArgs(p);
    const id = k.newId();
    const refNo = await k.nextRef(t.inboxItems);
    await k.batch([
      k.db.insert(t.inboxItems).values({ id, ...k.stamps(), refNo, text, projectId: project?.project.id ?? null }),
      k.event('inbox', id, 'created'),
    ]);
    const ref = `i${refNo}`;
    return [
      ok([s(ref, 'default', { bold: true, ref }), s(' added to inbox'), ...(project ? [s(' · '), projectSpan(project)] : [])]),
      ...(refNo === 1 ? [hint('Sort it later with: triage')] : []),
      data(inboxData(await k.inboxByRef(refNo), project?.path ?? null)),
    ];
  },
};
