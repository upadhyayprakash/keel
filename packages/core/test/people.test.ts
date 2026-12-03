import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { calendar } from '../src/ics';
import type { Keel } from '../src/keel';
import { renderText } from '../src/render-text';
import { fromWall, parseWhen, parseZone } from '../src/zones';
import { openTestKeel } from './helpers';

// Thursday 3 December 2026, 15:00 local time. The clock can be moved.
let clock = new Date(2026, 11, 3, 15, 0);
const now = () => clock;
let keel: Keel;
let dir: string;
const run = async (line: string) => renderText(await keel.run(line));
const json = async (line: string) => {
  const block = (await keel.exec(`${line} --json`)).blocks[0];
  if (block?.kind !== 'raw') throw new Error('expected raw JSON');
  const out = JSON.parse(block.text) as { ok: boolean; data: any; error?: string };
  if (!out.ok) throw new Error(out.error);
  return out.data;
};
const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));

beforeEach(async () => {
  clock = new Date(2026, 11, 3, 15, 0);
  keel = await openTestKeel(now);
  dir = mkdtempSync(join(tmpdir(), 'keel-people-'));
  await keel.run('client new cafe "Cafe"');
  await keel.run('project new cafe/app "App"');
  await keel.run('client new acme "Acme"');
  await keel.run('project new acme/site "Site"'); // becomes the context
});
afterEach(() => {
  keel.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('time zones', () => {
  it('reads a wall clock in a named zone, across daylight saving', () => {
    expect(fromWall(2026, 12, 5, 9, 0, 'America/Chicago').toISOString()).toBe('2026-12-05T15:00:00.000Z');
    expect(fromWall(2026, 7, 5, 9, 0, 'America/Chicago').toISOString()).toBe('2026-07-05T14:00:00.000Z');
    expect(fromWall(2026, 12, 5, 20, 30, 'Asia/Kolkata').toISOString()).toBe('2026-12-05T15:00:00.000Z');
    expect(parseWhen('sat 9am', clock, { zone: parseZone('central'), forward: true, needTime: true })).toBe('2026-12-05T15:00:00.000Z');
    expect(parseWhen('2026-12-01 21:28', clock, { zone: 'Asia/Kolkata', forward: false, needTime: false })).toBe('2026-12-01T15:58:00.000Z');
  });
  it('lets a zone written in the text win, and refuses nonsense', () => {
    expect(parseWhen('5 dec 9am UTC', clock, { zone: 'Asia/Kolkata', forward: true, needTime: true })).toBe('2026-12-05T09:00:00.000Z');
    expect(() => parseWhen('saturday', clock, { forward: true, needTime: true })).toThrow(/no time of day/);
    expect(() => parseZone('Mars/Base')).toThrow(/Unknown time zone/);
  });
});

describe('profile and timeline', () => {
  it('sets a profile, logs messages and moves the stage forward only', async () => {
    await run('person set @asha name:"Asha Rao" role:CEO org:"Acme" tz:central url:https://example.com/asha +cafe/app');
    await run('log @asha "sent a connection note" dir:out via:linkedin at:"2026-12-01 21:28" text:"Hi Asha, could I get your take?"');
    later(1);
    await run('log @asha "offered Saturday" dir:in via:linkedin');
    later(1);
    await run('log @asha "thanked them" dir:out via:linkedin');
    const brief = await json('person @asha');
    expect(brief).toMatchObject({ name: 'Asha Rao', timezone: 'America/Chicago', projects: [{ project: 'cafe/app', stage: 'replied' }] });
    expect(brief.timeline.map((i: any) => i.direction)).toEqual(['out', 'in', 'out']);
    expect(brief.timeline[0].project).toBe('cafe/app');
    const shown = await run('person @asha');
    expect(shown).toContain('Hi Asha, could I get your take?');
    expect(shown).toContain('TIMELINE · 3');
  });

  it('never files under the working project by guesswork', async () => {
    await run('log @bo "met at a meetup"');
    expect((await json('person @bo')).timeline[0].project).toBeNull();
  });

  it('keeps long text with both kinds of quote from a file', async () => {
    const file = join(dir, 'm.txt');
    writeFileSync(file, `I'm "in".\nSecond line\n`);
    await run(`log @bo "reply" dir:in textfile:${file}`);
    expect((await json('person @bo')).timeline[0].text).toBe(`I'm "in".\nSecond line`);
  });

  it('refuses the future, unknown channels and @me', async () => {
    expect(await run('log @bo "x" at:"2026-12-09 10:00"')).toContain('already happened');
    expect(await run('log @bo "x" via:pigeon')).toContain('Unknown channel');
    expect(await run('log @me "x"')).toContain('is you');
    expect(await run('who')).toContain('Nobody yet');
  });

  it('removes a wrong entry', async () => {
    await run('log @bo "oops"');
    await run('log rm n1');
    expect((await json('person @bo')).timeline).toEqual([]);
  });
});

describe('timed follow-ups', () => {
  it('saves a reminder with a draft, shows it, and moves it with the due date', async () => {
    const out = await run('owe "send the follow-up" @asha +cafe/app remind:"tomorrow 7:30pm" draft:"Does 9am work?" --unless-reply');
    expect(out).toContain('only if no reply');
    const [c] = (await json('ls')).commitments;
    expect(c).toMatchObject({ dueOn: '2026-12-04', draft: 'Does 9am work?', unlessReply: true, remindAt: new Date(2026, 11, 4, 19, 30).toISOString() });
    expect(await run('today')).toContain('draft ready');
    expect(await run('show c1')).toContain('Does 9am work?');
    await run('set c1 due:2026-12-08');
    expect((await json('ls')).commitments[0].remindAt).toBe(new Date(2026, 11, 8, 19, 30).toISOString());
  });

  it('drops "only if no reply" follow-ups when they answer, and only those', async () => {
    await run('owe "chase" @asha +cafe/app due:fri --unless-reply');
    await run('owe "send deck" @asha +cafe/app due:fri');
    later(5);
    const out = await run('log @asha "yes, works" dir:in via:linkedin');
    expect(out).toContain('c1 dropped');
    expect((await json('ls')).commitments.map((c: any) => c.ref)).toEqual(['c2']);
  });

  it('keeps the follow-up when an older message is filled in later, or when you write', async () => {
    await run('owe "chase" @asha +cafe/app due:fri --unless-reply');
    await run('log @asha "their first reply" dir:in at:"2026-12-01 21:28"');
    await run('log @asha "I wrote" dir:out');
    expect((await json('ls')).commitments).toHaveLength(1);
  });

  it('refuses --unless-reply where it makes no sense', async () => {
    expect(await run('wait "their answer" @asha due:fri --unless-reply')).toContain('--unless-reply');
  });
});

describe('meetings', () => {
  it('plans in their zone, shows both clocks, and moves through statuses', async () => {
    await run('person set @asha name:"Asha Rao" tz:central +cafe/app');
    const out = await run('meet @asha "Intro" at:"sat 9am" tz:central for:20 link:https://meet.example/abc');
    expect(out).toContain('Chicago');
    const m = (await json('meet ls')).meetings[0];
    expect(m).toMatchObject({ ref: 'm1', startsAt: '2026-12-05T15:00:00.000Z', minutes: 20, status: 'proposed', project: 'cafe/app' });
    expect(await run('today')).toContain('Intro');
    await run('meet confirm m1');
    await run('meet set m1 at:"sat 10am"'); // read in their zone, as before
    expect((await json('meet ls')).meetings[0].startsAt).toBe('2026-12-05T16:00:00.000Z');
    await run('meet held m1');
    expect((await json('person @asha')).projects[0].stage).toBe('met');
    expect((await json('meet ls')).meetings).toEqual([]);
  });

  it('needs a time that has not passed', async () => {
    expect(await run('meet @asha at:"saturday"')).toContain('no time of day');
    expect(await run('meet @asha at:"2026-12-01 9am"')).toContain('passed');
  });
});

describe('resources and who', () => {
  it('records who got what, and lists people by project', async () => {
    await run('res add "Demo video" link:~/demo.mp4 +cafe/app');
    await run('share r1 @asha via:linkedin');
    expect((await json('res ls')).resources[0].sharedWith).toEqual(['asha']);
    const rows = (await json('who +cafe')).people;
    expect(rows).toMatchObject([{ handle: 'asha', project: 'cafe/app', stage: 'contacted', quiet: false }]);
    expect(await run('who +acme')).toContain('Nobody yet');
    later(60 * 24 * 9);
    expect((await json('who +cafe')).people[0]).toMatchObject({ quiet: true, quietDays: 9 });
    expect(await run('today')).toContain('PEOPLE GOING QUIET');
  });
});

describe('calendar file', () => {
  it('writes meetings and timed follow-ups with alerts and stable ids', async () => {
    await run('meet @asha "Intro" at:"sat 9am" tz:central +cafe/app');
    await run('owe "send the follow-up" @asha +cafe/app remind:"tomorrow 7:30pm" draft:"Line one; two, three"');
    const file = join(dir, 'k.ics');
    expect(await run(`ics out:${file}`)).toContain('2 events written');
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('DTSTART:20261205T150000Z');
    expect(text.match(/BEGIN:VALARM/g)).toHaveLength(3);
    expect(text.replace(/\r\n /g, '')).toContain('Line one\; two\\, three');
    const uids = text.match(/UID:.*/g);
    await run('meet cancel m1');
    expect(await run(`ics out:${file}`)).toContain('Cancelled');
    const again = readFileSync(file, 'utf8');
    expect(again.match(/UID:.*/g)).toEqual(uids);
    expect(again).toContain('STATUS:CANCELLED');
    expect(await run(`ics out:${join(dir, 'notes.txt')}`)).toContain('must end in .ics');
  });

  it('folds long lines without breaking characters', () => {
    const text = calendar([{ uid: 'u', start: '2026-12-05T15:00:00.000Z', minutes: 15, summary: 'é'.repeat(120), alerts: [0], updatedAt: '2026-12-03T00:00:00.000Z' }], '2026-12-03T00:00:00.000Z');
    for (const l of text.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(text.replace(/\r\n /g, '')).toContain('é'.repeat(120));
  });
});

describe('keeping data together', () => {
  it('moves history on merge, removes it with a project, and round-trips through export', async () => {
    await run('res add "Deck" +cafe/app');
    await run('share r1 @ash');
    await run('log @asha "hello" dir:out +cafe/app');
    await run('meet @ash "Chat" at:"sat 9am"');
    await run('person merge @ash @asha');
    const brief = await json('person @asha');
    expect([brief.timeline.length, brief.meetings.length, brief.shared.length, brief.projects.length]).toEqual([2, 1, 1, 1]);

    const dump = await run('export');
    expect(await run('export --md')).toContain('## People');
    const file = join(dir, 'b.json');
    writeFileSync(file, dump);
    keel.close();
    keel = await openTestKeel(now);
    await run(`import ${file}`);
    expect((await json('person @asha')).timeline).toHaveLength(2);

    const gone = await keel.exec('project delete cafe/app');
    expect(renderText(gone.blocks)).toContain('timeline, meeting or resource');
    await keel.answer(gone.session!, 'cafe/app');
    const after = await json('person @asha');
    expect([after.timeline.length, after.meetings.length, after.shared.length, after.projects.length]).toEqual([0, 0, 0, 0]);
  });
});
