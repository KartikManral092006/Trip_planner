import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CsvError,
  type HumanFiles,
  loadHumanData,
  parseCsv,
  readPlaceChecks,
  readRatings,
} from '../../../eval/humanFiles.ts';
import { type SheetKey, writeSheetKey } from '../../../eval/sheets.ts';

/*
 * Reading the files the human writes from the sheets (D86). Every file here is made in a
 * temporary folder: the tests never write eval/human_ratings.csv or eval/place_checks.csv.
 */

const place = (code: string, kind: 'match' | 'miss') => ({
  code,
  kind,
  scenarioId: 'a',
  attempt: 1,
  destination: 'kyoto' as const,
  dayNo: 1,
  position: 1,
  name: 'Kinkaku-ji',
  placeId: kind === 'match' ? 'p' : null,
  matchedName: kind === 'match' ? 'Kinkaku-ji' : null,
  matchedAddress: kind === 'match' ? 'Kyoto' : null,
});

const KEY: SheetKey = {
  createdAt: '2026-12-30T10:00:00.000Z',
  seeds: { rating: 1, places: 2 },
  eligible: { scenarios: 2, matches: 2, misses: 2 },
  ratings: [
    { code: 'R01', scenarioId: 'a', system: 'agent', attempt: 1 },
    { code: 'R02', scenarioId: 'b', system: 'baseline', attempt: 1 },
    { code: 'R03', scenarioId: 'a', system: 'baseline', attempt: 2 },
    { code: 'R04', scenarioId: 'b', system: 'agent', attempt: 1 },
  ],
  places: [
    place('P01', 'match'),
    place('P02', 'match'),
    place('P03', 'miss'),
    place('P04', 'miss'),
  ],
};

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, any line ending, a byte-order mark and blank lines', () => {
    const text =
      '﻿code,rating,comment\r\nR01,4,"good, but long"\r\n\r\nR02,2,"said ""no"""\n' +
      'R03,5,"two\nlines"\nR04,3,\n';
    expect(parseCsv(text)).toEqual([
      { line: 1, cells: ['code', 'rating', 'comment'] },
      { line: 2, cells: ['R01', '4', 'good, but long'] },
      { line: 4, cells: ['R02', '2', 'said "no"'] },
      { line: 5, cells: ['R03', '5', 'two\nlines'] },
      { line: 7, cells: ['R04', '3', ''] },
    ]);
  });

  it('refuses a quote that is never closed', () => {
    expect(() => parseCsv('code,rating\nR01,"4\n')).toThrow(CsvError);
  });
});

describe('readRatings', () => {
  it('turns codes into scenarios and systems; an empty rating is not done yet', () => {
    const read = readRatings(
      'code,rating,comment\nR01,4,\nr02, 2 ,ok\nR03,,\n',
      KEY,
      'ratings.csv',
    );
    expect(read).toEqual({
      ok: true,
      value: {
        ratings: [
          { scenarioId: 'a', system: 'agent', rating: 4 },
          { scenarioId: 'b', system: 'baseline', rating: 2 },
        ],
        onSheet: 4,
      },
    });
  });

  it('reports every row it cannot use, with its line', () => {
    const read = readRatings('code,rating\nR01,4.5\nR09,3\nR02,2\nR02,3\n', KEY, 'ratings.csv');
    expect(read).toEqual({
      ok: false,
      problems: [
        'ratings.csv, line 2: R01\'s rating must be a whole number from 1 to 5, not "4.5".',
        'ratings.csv, line 3: "R09" is not a code on the sheet.',
        'ratings.csv, line 5: R02 is listed twice.',
      ],
    });
  });

  it('needs a first line naming the columns', () => {
    expect(readRatings('R01,4\n', KEY, 'ratings.csv')).toEqual({
      ok: false,
      problems: ['ratings.csv: the first line must name the columns, such as code,rating,comment.'],
    });
  });
});

describe('readPlaceChecks', () => {
  it('reads each verdict for its kind of place, and counts unsure apart', () => {
    const read = readPlaceChecks(
      'code,verdict\nP01,right\nP02,Wrong\nP03,on_map\nP04,unsure\n',
      KEY,
      'checks.csv',
    );
    expect(read).toEqual({
      ok: true,
      value: {
        checks: [
          { kind: 'match', right: true },
          { kind: 'match', right: false },
          { kind: 'miss', finding: 'on_map' },
        ],
        unsure: 1,
        onSheet: 4,
      },
    });
  });

  it('refuses a verdict meant for the other kind of place', () => {
    const read = readPlaceChecks('code,verdict\nP01,on_map\nP03,right\n', KEY, 'checks.csv');
    expect(read).toEqual({
      ok: false,
      problems: [
        'checks.csv, line 2: P01 is a match: its verdict must be one of right, wrong, unsure, not "on_map".',
        'checks.csv, line 3: P03 is a name not found: its verdict must be one of on_map, elsewhere, nowhere, unsure, not "right".',
      ],
    });
  });
});

describe('loadHumanData', () => {
  let dir: string;
  let files: HumanFiles;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'tripwise-human-'));
    files = {
      key: path.join(dir, 'sheet-key.json'),
      ratings: path.join(dir, 'human_ratings.csv'),
      placeChecks: path.join(dir, 'place_checks.csv'),
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('has nothing while the files do not exist', () => {
    expect(loadHumanData(files)).toEqual({
      ok: true,
      value: { ratings: null, placeChecks: null },
    });
  });

  it('refuses ratings written before the sheets were drawn', () => {
    writeFileSync(files.ratings, 'code,rating\nR01,4\n');
    expect(loadHumanData(files)).toEqual({
      ok: false,
      problems: [
        'human_ratings.csv exists, but the sheets have not been drawn yet (npm run eval -- --sheets).',
      ],
    });
  });

  it('reads both files against the key, and reports a bad one', () => {
    writeSheetKey(files.key, KEY);
    writeFileSync(files.ratings, 'code,rating\nR01,4\n');
    writeFileSync(files.placeChecks, 'code,verdict\nP03,nowhere\n');
    const read = loadHumanData(files);
    expect(read.ok && read.value.ratings?.ratings).toEqual([
      { scenarioId: 'a', system: 'agent', rating: 4 },
    ]);
    expect(read.ok && read.value.placeChecks?.checks).toEqual([
      { kind: 'miss', finding: 'nowhere' },
    ]);

    writeFileSync(files.placeChecks, 'code,verdict\nP03,maybe\n');
    const bad = loadHumanData(files);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.problems[0]).toMatch(
      /^place_checks\.csv, line 2: P03 is a name not found/,
    );
  });
});
