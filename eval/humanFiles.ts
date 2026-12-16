import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { MISS_FINDINGS, type MissFinding, type PlaceCheck, type Rating } from './metrics.ts';
import { readSheetKey, type SheetKey } from './sheets.ts';

/*
 * The two files the human writes from the sheets (D86). The evaluation only reads them:
 *
 *   eval/human_ratings.csv   code,rating,comment    (PLAN.md section 12)
 *   eval/place_checks.csv    code,verdict,comment
 *
 * A row with an empty rating or verdict is not done yet, so the human can work over
 * several sittings. Anything else the file cannot mean is reported with its line number,
 * and the report is not written until it is fixed: a silently dropped row would change
 * the numbers.
 */

export type Read<T> = { ok: true; value: T } | { ok: false; problems: string[] };

export class CsvError extends Error {}

/** CSV as spreadsheets write it: commas, double quotes ("" inside quotes), any line ending. */
export function parseCsv(text: string): { line: number; cells: string[] }[] {
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;
  const source = text.startsWith('﻿') ? text.slice(1) : text;
  const endRecord = () => {
    cells.push(cell);
    if (cells.length > 1 || cells[0]?.trim() !== '') records.push({ line: recordLine, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < source.length; i++) {
    const character = source[i] as string;
    if (quoted) {
      if (character === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (character === '"') quoted = false;
      else {
        if (character === '\n') line++;
        cell += character;
      }
    } else if (character === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
    } else if (character === ',') {
      cells.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[i + 1] === '\n') i++;
      endRecord();
      line++;
      recordLine = line;
    } else cell += character;
  }
  if (quoted) throw new CsvError(`line ${recordLine}: a quoted value is never closed`);
  endRecord();
  return records;
}

interface SheetFile<Entry, Result> {
  name: string;
  column: string;
  entries: ReadonlyMap<string, Entry>;
  /** The row's value, or a problem to report. */
  parse: (value: string, entry: Entry, code: string) => { result: Result } | { problem: string };
}

function readSheetFile<Entry, Result>(
  text: string,
  file: SheetFile<Entry, Result>,
): Read<{ code: string; entry: Entry; result: Result }[]> {
  let records;
  try {
    records = parseCsv(text);
  } catch (error) {
    if (error instanceof CsvError)
      return { ok: false, problems: [`${file.name}, ${error.message}`] };
    throw error;
  }
  const [header, ...rows] = records;
  const columns = header?.cells.map((cell) => cell.trim().toLowerCase()) ?? [];
  const codeAt = columns.indexOf('code');
  const valueAt = columns.indexOf(file.column);
  if (codeAt === -1 || valueAt === -1)
    return {
      ok: false,
      problems: [
        `${file.name}: the first line must name the columns, such as code,${file.column},comment.`,
      ],
    };

  const problems: string[] = [];
  const seen = new Set<string>();
  const done: { code: string; entry: Entry; result: Result }[] = [];
  for (const row of rows) {
    const where = `${file.name}, line ${row.line}`;
    const code = (row.cells[codeAt] ?? '').trim().toUpperCase();
    const value = (row.cells[valueAt] ?? '').trim();
    const entry = file.entries.get(code);
    if (entry === undefined) {
      problems.push(`${where}: ${JSON.stringify(code.slice(0, 20))} is not a code on the sheet.`);
      continue;
    }
    if (seen.has(code)) {
      problems.push(`${where}: ${code} is listed twice.`);
      continue;
    }
    seen.add(code);
    if (value === '') continue;
    const parsed = file.parse(value, entry, code);
    if ('problem' in parsed) problems.push(`${where}: ${parsed.problem}`);
    else done.push({ code, entry, result: parsed.result });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: done };
}

const show = (value: string) => JSON.stringify(value.slice(0, 40));

export interface HumanRatings {
  ratings: Rating[];
  onSheet: number;
}

const ratingSchema = z.enum(['1', '2', '3', '4', '5']);

export function readRatings(text: string, key: SheetKey, name: string): Read<HumanRatings> {
  const read = readSheetFile<SheetKey['ratings'][number], Rating>(text, {
    name,
    column: 'rating',
    entries: new Map(key.ratings.map((rated) => [rated.code, rated])),
    parse: (value, rated, code) => {
      const parsed = ratingSchema.safeParse(value);
      return parsed.success
        ? {
            result: {
              scenarioId: rated.scenarioId,
              system: rated.system,
              rating: Number(parsed.data),
            },
          }
        : { problem: `${code}'s rating must be a whole number from 1 to 5, not ${show(value)}.` };
    },
  });
  if (!read.ok) return read;
  return {
    ok: true,
    value: { ratings: read.value.map((row) => row.result), onSheet: key.ratings.length },
  };
}

export interface HumanPlaceChecks {
  checks: PlaceCheck[];
  /** Rows marked unsure: given a verdict, but left out of the rates. */
  unsure: number;
  onSheet: number;
}

const VERDICTS = {
  match: z.enum(['right', 'wrong', 'unsure']),
  miss: z.enum([...MISS_FINDINGS, 'unsure']),
};

export function readPlaceChecks(text: string, key: SheetKey, name: string): Read<HumanPlaceChecks> {
  const read = readSheetFile<SheetKey['places'][number], PlaceCheck | 'unsure'>(text, {
    name,
    column: 'verdict',
    entries: new Map(key.places.map((place) => [place.code, place])),
    parse: (value, place, code) => {
      const schema = VERDICTS[place.kind];
      const parsed = schema.safeParse(value.toLowerCase());
      if (!parsed.success)
        return {
          problem:
            `${code} is ${place.kind === 'match' ? 'a match' : 'a name not found'}: its verdict ` +
            `must be one of ${schema.options.join(', ')}, not ${show(value)}.`,
        };
      const verdict = parsed.data;
      if (verdict === 'unsure') return { result: 'unsure' };
      return {
        result:
          place.kind === 'match'
            ? { kind: 'match', right: verdict === 'right' }
            : // A name not found's schema allows only findings once unsure is ruled out.
              { kind: 'miss', finding: verdict as MissFinding },
      };
    },
  });
  if (!read.ok) return read;
  const checks = read.value.flatMap((row) => (row.result === 'unsure' ? [] : [row.result]));
  return {
    ok: true,
    value: { checks, unsure: read.value.length - checks.length, onSheet: key.places.length },
  };
}

export interface HumanData {
  ratings: HumanRatings | null;
  placeChecks: HumanPlaceChecks | null;
}

export interface HumanFiles {
  key: string;
  ratings: string;
  placeChecks: string;
}

/** What the human has done so far; each part is null while its file does not exist. */
export function loadHumanData(files: HumanFiles): Read<HumanData> {
  const problems: string[] = [];
  let key: SheetKey | null = null;
  try {
    key = readSheetKey(files.key);
  } catch (error) {
    return { ok: false, problems: [(error as Error).message] };
  }
  const read = <T>(
    file: string,
    reader: (text: string, key: SheetKey, name: string) => Read<T>,
  ): T | null => {
    if (!existsSync(file)) return null;
    const name = path.basename(file);
    if (key === null) {
      problems.push(
        `${name} exists, but the sheets have not been drawn yet (npm run eval -- --sheets).`,
      );
      return null;
    }
    const result = reader(readFileSync(file, 'utf8'), key, name);
    if (result.ok) return result.value;
    problems.push(...result.problems);
    return null;
  };
  const data: HumanData = {
    ratings: read(files.ratings, readRatings),
    placeChecks: read(files.placeChecks, readPlaceChecks),
  };
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: data };
}
