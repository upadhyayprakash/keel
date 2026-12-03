import { inbox, owe, wait } from './capture';
import { done, drop, focus, nudge, renegotiate, set } from './edit';
import { exportCommand, importCommand } from './backup';
import { goal } from './goals';
import { list as listCommand } from './lists';
import { helpCommand, theme } from './misc';
import { meeting } from './meeting';
import { ics, log, meet, res, share, who } from './people';
import { client, person, project } from './manage';
import { park, switchCommand } from './projects';
import { review } from './review';
import type { Command } from './shared';
import { summary } from './summary';
import { triage } from './triage';
import { ls, show, today } from './views';

export type { Command, Flow, Step } from './shared';

const list: Command[] = [];
const help = helpCommand(() => list);

list.push(
  today,
  owe,
  wait,
  inbox,
  meeting,
  ls,
  show,
  focus,
  done,
  drop,
  renegotiate,
  nudge,
  set,
  goal,
  listCommand,
  log,
  who,
  meet,
  res,
  share,
  ics,
  switchCommand,
  park,
  triage,
  review,
  summary,
  client,
  project,
  person,
  theme,
  exportCommand,
  importCommand,
  help,
);

export const commands: readonly Command[] = list;

/** Shortcuts that expand to a full command line. */
const EXPANSIONS: Record<string, string> = { clients: 'client ls', projects: 'project ls', people: 'person ls', inbox: 'ls inbox', goals: 'goal ls', lists: 'list ls' };

export function expand(name: string): string | undefined {
  return EXPANSIONS[name];
}

export function findCommand(name: string): Command | undefined {
  return list.find((c) => c.name === name || c.aliases?.includes(name));
}
