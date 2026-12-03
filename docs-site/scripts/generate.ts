// Generates the parts of the docs site that must never drift from the code:
//   reference/commands.mdx  from Keel's own command list (`help --json`) plus the examples below
//   changelog.mdx           from CHANGELOG.md
//   images, logo, favicon   copied from assets/brand
//   images/login/*.svg      the login diagrams, drawn by diagrams.ts
// Run from the repo root: pnpm docs:generate. CI fails if the committed output is stale.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keel } from '../../packages/core/src/index';
import { writeDiagrams } from './diagrams';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(site, '..');
const GITHUB = 'https://github.com/upadhyayprakash/keel/blob/main';

interface CommandInfo {
  name: string;
  usage: string;
  summary: string;
  interactive: boolean;
}

/** Hand-written examples for each command. The script fails if a command is missing here. */
const EXAMPLES: Record<string, { examples: string[]; note?: string }> = {
  today: { examples: ['today', 'today +acme'], note: 'Shows the project you are working on, your focus, what is due or late, follow-ups, the next three days and projects going quiet.' },
  owe: {
    examples: ['owe send pricing deck @ravi due:thu', 'owe revised SOW @ravi due:mon +northwind/portal from:slack:https://acme.slack.com/archives/C1/p2', 'owe contract review @priya due:+3d #legal', 'owe send the follow-up @ravi remind:"fri 7:30pm" draft:"Does Saturday work?" --unless-reply'],
    note: 'Lands in the project you are working on unless you add `+client/project`.',
  },
  wait: { examples: ['wait design files @meera due:fri', 'wait API keys @tom due:tomorrow +northwind/portal'] },
  in: { examples: ['in ask Ravi about the phase 2 budget', 'in check the contract renewal date +acme/website'], note: 'No person or date needed. Sort it later with `triage`.' },
  meeting: {
    examples: ['meeting +acme/website "weekly sync"'],
    note: 'Then type one line per item: `> pricing deck to @ravi due:thu` for something you owe, `< design files from @meera due:fri` for something you wait on, anything else is a note. An empty line ends the meeting and asks before saving.',
  },
  ls: { examples: ['ls', 'ls owe', 'ls wait @meera', 'ls overdue +acme', 'ls inbox'] },
  show: { examples: ['show c12', 'show p3', 'show i5', 'show g1', 'show l1'] },
  focus: { examples: ['focus c12 c15', 'focus clear'], note: 'Up to three. Everything else stays visible below the line.' },
  done: { examples: ['done c12'] },
  drop: { examples: ['drop c12', 'drop i5'] },
  renegotiate: { examples: ['renegotiate c12 due:mon'], note: 'For a date you agreed with the other person. It counts differently from a silent slip in the weekly summary.' },
  nudge: { examples: ['nudge c15'], note: 'Records that you followed up on something you are waiting on.' },
  set: { examples: ['set c12 title:"send revised deck" due:fri', 'set c12 @priya +northwind/portal', 'set p3 status:paused', 'set p3 title:"Website v2" slug:site'] },
  switch: {
    examples: ['switch northwind/portal', 'switch acme/website where:"pricing page half done" next:"send deck"'],
    note: 'Asks three short questions about the project you are leaving (where you are, what is next, what you are unsure about), then shows the note you left on the one you are going to.',
  },
  park: { examples: ['park', 'park where:"draft sent" next:"wait for feedback"'], note: 'Saves a resume note and leaves you in no project.' },
  triage: { examples: ['triage'], note: 'Walks the inbox one item at a time: turn it into an owe or wait, keep it, or drop it.' },
  review: { examples: ['review'], note: 'The Friday review: inbox, overdue items, follow-ups, resume notes, next week’s priorities, then the week summary.' },
  summary: { examples: ['summary', 'summary day', 'summary last +acme'] },
  client: {
    examples: ['client new acme "Acme Corp"', 'clients', 'client rename acme "Acme Inc"', 'client rename acme slug:acme-inc', 'client archive acme', 'client delete acme'],
    note: 'Deleting shows what goes with the client and asks you to type its slug. `--yes` skips the question in scripts.',
  },
  project: { examples: ['project new acme/website "Website rebuild"', 'projects', 'project delete p3'] },
  person: {
    examples: ['people', 'person @ravi', 'person set @ravi name:"Ravi Kumar" role:CTO tz:Asia/Kolkata +acme/website', 'person rename @ravi "Ravi Kumar"', 'person merge @rav @ravi'],
    note: '`person @ravi` is the brief: profile, meetings, next actions, timeline and what you shared. See [People and follow-ups](/guides/people).',
  },
  log: { examples: ['log @ravi "offered Saturday" dir:in via:linkedin', 'log @ravi "sent the proposal" dir:out via:email at:"yesterday 6pm" +acme/website', 'log rm n3'], note: 'A `dir:in` entry drops follow-ups made with `--unless-reply`.' },
  who: { examples: ['who', 'who +acme', 'who +acme/website'] },
  meet: { examples: ['meet @ravi "Intro call" at:"sat 9am" tz:central for:20', 'meet ls', 'meet confirm m1', 'meet set m1 at:"sat 10am" link:https://meet.google.com/abc-defg-hij', 'meet held m1'], note: 'Without `tz:` the time is yours. Both clocks are shown.' },
  res: { examples: ['res add "Demo video" link:~/demo.mp4 +acme/website', 'res ls', 'res set r1 link:https://example.com/demo', 'res rm r1'] },
  share: { examples: ['share r1 @ravi via:email'] },
  ics: { examples: ['ics out:~/keel.ics', 'ics @ravi out:~/ravi.ics'], note: 'Upcoming meetings and timed follow-ups, with alerts. Import the file into your calendar.' },
  theme: { examples: ['theme', 'theme light', 'theme auto'] },
  export: { examples: ['export > keel-backup.json', 'export --md > keel.md'] },
  import: { examples: ['import keel-backup.json'], note: 'Only into an empty database, so nothing is ever overwritten.' },
  goal: {
    examples: [
      'goal new "Run 5 km"',
      'goal new "Read a book" done:"last page" due:+3w obstacle:"tired evenings" plan:"If I am tired, then I will read 2 pages" step:"pick the book" step:"read chapter 1"',
      'goals',
      'goals --all',
      'goal show g1',
      'goal step done g1 2',
      'goal done g1',
      'goal drop g1',
      'goal drop g1 happened:"lost interest" why:"it was not my goal" change:"pick one I want"',
    ],
    note: 'Asks what done looks like, the deadline, the time you will give it, what could get in the way and an if-then plan, then one step at a time with when and where it happens and a smaller version for a bad day. Anything given inline is not asked. When past goals ran late, it offers a padded deadline. `goal done` and `goal drop` ask three review questions (or take `happened:`, `why:` and `change:`). See [Goals](/guides/goals).',
  },
  list: {
    examples: [
      'list new "D-mart groceries" --tracked #groceries item:milk item:eggs',
      'list new "Release checklist" --tracked +acme/website',
      'list',
      'list ls #groceries',
      'list show l1',
      'list add l1 item:bread item:rice',
      'list done l1 1 2 4-6',
      'list state l1 3 blocked',
      'list order l1 3 to 1',
      'list set l1 sort:state',
      'list reset l1',
      'list archive l1',
      'list move l1 +acme/website',
      'list cover l1 ~/covers/groceries.svg dark:~/covers/groceries-dark.svg',
    ],
    note: 'A plain list is just things. A tracked list gives each item a state (open, doing, blocked, done) and counts them: "4 of 7 done". Items are named by their number in `list show`. Lists live under a project: name one with `+client/project`, a client alone for its General project, or nothing for the project you are working on (or Personal). `lists` is the same as `list`. See [Lists](/guides/lists).',
  },
  help: { examples: ['help', 'help --json'] },
};

/** Commands that live in the `keel` program itself rather than the shared command list. */
const PROGRAM: Array<{ usage: string; summary: string; examples: string[] }> = [
  { usage: 'keel', summary: 'Open the Keel shell: type commands without the keel prefix, with Tab completion and history.', examples: ['keel', 'keel shell'] },
  {
    usage: 'keel serve [--port 4242] [--public-url https://<name>] [--host <address> --cert <file> --key <file>]',
    summary: 'Open the same terminal in your browser. On this machine only, unless you add --public-url (behind an HTTPS tunnel) or --host; both need a passkey login.',
    examples: ['keel serve', 'keel serve --public-url https://keel.example.ts.net'],
  },
  { usage: 'keel db | keel db connect <address> | keel db disconnect', summary: 'Show where your data lives, or sync it across devices.', examples: ['keel db', 'keel db connect libsql://keel-<you>.turso.io', 'keel db disconnect'] },
  {
    usage: 'keel auth | keel auth passkey add|list|remove | keel auth totp enable [--label <name>]|disable | keel auth sessions [revoke <id>|--all]',
    summary: 'Pair your phone with a passkey for keel serve --public-url, turn six-digit codes on as a fallback, and see or end sessions.',
    examples: ['keel auth', 'keel auth passkey add --name "My iPhone"', 'keel auth passkey remove "My iPhone"', 'keel auth totp enable --label "Keel"', 'keel auth sessions revoke --all'],
  },
  { usage: 'keel completion zsh|bash', summary: 'Print the shell completion script.', examples: ['echo \'eval "$(keel completion zsh)"\' >> ~/.zshrc'] },
  { usage: 'keel --version', summary: 'Print the installed version.', examples: ['keel --version'] },
];

const GROUPS: Array<[string, string[]]> = [
  ['Capture', ['owe', 'wait', 'in', 'meeting']],
  ['Daily', ['today', 'focus', 'ls', 'show']],
  ['Close the loop', ['done', 'drop', 'renegotiate', 'nudge', 'set']],
  ['Projects and context', ['switch', 'park', 'client', 'project', 'person']],
  ['Weekly', ['triage', 'review', 'summary']],
  ['Goals', ['goal']],
  ['Lists', ['list']],
  ['People', ['log', 'who', 'meet', 'res', 'share', 'ics']],
  ['Data and settings', ['export', 'import', 'theme', 'help']],
];

const header = (title: string, description: string) =>
  `---\ntitle: "${title}"\ndescription: "${description}"\n---\n\n{/* Generated by docs-site/scripts/generate.ts. Edit that script, not this file. */}\n`;

async function commandList(): Promise<CommandInfo[]> {
  const keel = await Keel.open({ url: ':memory:' });
  try {
    const result = await keel.exec('help --json');
    const block = result.blocks[0];
    if (block?.kind !== 'raw') throw new Error('help --json did not print JSON');
    return (JSON.parse(block.text) as { data: { commands: CommandInfo[] } }).data.commands;
  } finally {
    keel.close();
  }
}

function commandsPage(commands: CommandInfo[]): string {
  const missing = commands.filter((c) => !EXAMPLES[c.name]).map((c) => c.name);
  const unknown = Object.keys(EXAMPLES).filter((name) => !commands.some((c) => c.name === name));
  const ungrouped = commands.filter((c) => !GROUPS.some(([, names]) => names.includes(c.name))).map((c) => c.name);
  if (missing.length || unknown.length || ungrouped.length) {
    throw new Error(`Docs out of step with the commands. Missing examples: ${missing.join(', ') || '-'}. Examples for unknown commands: ${unknown.join(', ') || '-'}. Not in a group: ${ungrouped.join(', ') || '-'}.`);
  }
  const byName = new Map(commands.map((c) => [c.name, c]));
  const out = [
    header('Commands', 'Every Keel command, with examples.'),
    'Type these in the Keel shell (run `keel`), in the browser terminal (`keel serve`), or after `keel` in any terminal: `today` and `keel today` are the same.',
    '',
    'Add `--json` to any command for machine-readable output. See [JSON output](/reference/json).',
  ];
  for (const [group, names] of GROUPS) {
    out.push('', `## ${group}`);
    for (const name of names) {
      const c = byName.get(name)!;
      const extra = EXAMPLES[name]!;
      out.push('', `### ${c.name}`, '', `${c.summary}.${c.interactive ? ' Asks questions as it goes.' : ''}`, '', '```text Usage', c.usage, '```');
      if (extra.note) out.push('', extra.note);
      out.push('', '```bash Examples', ...extra.examples, '```');
    }
  }
  out.push('', '## The keel program', '', 'These run in your terminal, outside the Keel shell.');
  for (const p of PROGRAM) {
    out.push('', `### ${p.usage.split(' ').slice(0, 2).join(' ')}`, '', p.summary, '', '```text Usage', p.usage, '```', '', '```bash Examples', ...p.examples, '```');
  }
  return out.join('\n') + '\n';
}

function changelogPage(): string {
  const text = readFileSync(join(repo, 'CHANGELOG.md'), 'utf8');
  const out = [header('Changelog', 'What changed in each release of Keel.')];
  const sections = text.split(/^## /m).slice(1);
  for (const section of sections) {
    const [titleLine, ...body] = section.split('\n');
    const m = /^\[([^\]]+)\](?: - (\S+))?/.exec(titleLine ?? '');
    if (!m || m[1] === 'Unreleased') continue;
    const content = body
      .filter((line) => !/^\[[^\]]+\]: /.test(line)) // link definitions at the end
      .join('\n')
      .replace(/\]\((docs\/[^)]+)\)/g, `](${GITHUB}/$1)`) // repo-relative links point at GitHub
      .trim();
    out.push('', `<Update label="${m[1]}" description="${m[2] ?? ''}">`, '', content, '', '</Update>');
  }
  return out.join('\n') + '\n';
}

function copyAssets(): void {
  const brand = join(repo, 'assets', 'brand');
  mkdirSync(join(site, 'images'), { recursive: true });
  mkdirSync(join(site, 'logo'), { recursive: true });
  copyFileSync(join(brand, 'png', 'keel-cli-welcome.png'), join(site, 'images', 'keel-shell.png'));
  copyFileSync(join(brand, 'png', 'keel-browser.png'), join(site, 'images', 'keel-browser.png'));
  copyFileSync(join(brand, 'keel-wordmark.svg'), join(site, 'logo', 'light.svg'));
  copyFileSync(join(brand, 'keel-wordmark-dark.svg'), join(site, 'logo', 'dark.svg'));
  copyFileSync(join(brand, 'keel-icon.svg'), join(site, 'favicon.svg'));
}

mkdirSync(join(site, 'reference'), { recursive: true });
writeFileSync(join(site, 'reference', 'commands.mdx'), commandsPage(await commandList()));
writeFileSync(join(site, 'changelog.mdx'), changelogPage());
copyAssets();
writeDiagrams(site);
console.log('Generated reference/commands.mdx, changelog.mdx, assets and diagrams.');
