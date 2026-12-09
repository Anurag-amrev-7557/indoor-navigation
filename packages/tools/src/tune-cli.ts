#!/usr/bin/env node
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseVenueMap } from '@indoor-nav/core';
import type { FieldRunInput } from './field-report.js';
import { tuneParameters } from './tune.js';

function main(): void {
  const args = process.argv.slice(2);
  const dirPath = args[0];
  const mapPath = args[1];

  if (dirPath === undefined || mapPath === undefined) {
    console.error(
      'Usage: tune <dir-of-logs> <map.json> [--full-grid] [--out reports/tuned-params.json]',
    );
    process.exit(1);
  }

  const fullGrid = args.includes('--full-grid');
  const outIdx = args.indexOf('--out');
  const outArg = outIdx !== -1 ? args[outIdx + 1] : undefined;
  const outPath = outArg ?? 'reports/tuned-params.json';

  const mapParsed = parseVenueMap(JSON.parse(readFileSync(mapPath, 'utf-8')) as unknown);
  if (!mapParsed.success) {
    console.error(`Invalid map JSON: ${mapParsed.error.message}`);
    process.exit(1);
  }

  const files = readdirSync(dirPath)
    .filter((f) => f.endsWith('.ndjson'))
    .sort();
  if (files.length === 0) {
    console.error(`No .ndjson files found in ${dirPath}`);
    process.exit(1);
  }

  const inputs: FieldRunInput[] = files.map((fileName) => ({
    fileName,
    ndjson: readFileSync(path.join(dirPath, fileName), 'utf-8'),
  }));

  const result = tuneParameters(inputs, mapParsed.data, { fullGrid });

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`, 'utf-8');

  console.log(
    `=== Tune (${result.cvStrategy}, n=${String(result.runCount)}, seeds=${result.seeds.join(',')}) ===`,
  );
  console.log(`Default CV median error: ${result.defaultCvMedianErrorM.toFixed(3)} m`);
  console.log(
    `Best candidate CV median error: ${result.bestCandidate.meanCvMedianErrorM.toFixed(3)} m (${result.bestCandidate.relativeImprovementPct.toFixed(1)}%, wins=${String(result.bestCandidate.foldWinsVsDefault)}/${String(result.bestCandidate.totalFolds)})`,
  );
  console.log(`Result: ${result.recommendationMessage}`);
  console.log(`Wrote ${outPath}`);
}

main();
