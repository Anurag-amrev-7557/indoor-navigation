#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseVenueMap } from '@indoor-nav/core';
import { generateFieldReport } from './field-report.js';
import type { FieldRunInput, RunMetadataSidecar } from './field-report.js';

function getGitCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'unknown';
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const dirPath = args[0];
  const mapPath = args[1];

  if (dirPath === undefined || mapPath === undefined) {
    console.error(
      'Usage: field-report <dir-of-logs> <map.json> [--out reports/report.md] [--seed 1] [--gt-uncertainty 0.3] [--anonymize]',
    );
    process.exit(1);
  }

  const outIdx = args.indexOf('--out');
  const outArg = outIdx !== -1 ? args[outIdx + 1] : undefined;
  const outPath = outArg ?? 'reports/report.md';

  const seedIdx = args.indexOf('--seed');
  const seed = seedIdx !== -1 && args[seedIdx + 1] !== undefined ? Number(args[seedIdx + 1]) : 1;

  const gtIdx = args.indexOf('--gt-uncertainty');
  const gtUncertainty =
    gtIdx !== -1 && args[gtIdx + 1] !== undefined ? Number(args[gtIdx + 1]) : 0.3;

  const anonymize = args.includes('--anonymize');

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

  const inputs: FieldRunInput[] = files.map((fileName) => {
    const ndjson = readFileSync(path.join(dirPath, fileName), 'utf-8');
    const metaPath = path.join(dirPath, fileName.replace(/\.ndjson$/i, '.meta.json'));
    if (existsSync(metaPath)) {
      const sidecar = JSON.parse(readFileSync(metaPath, 'utf-8')) as RunMetadataSidecar;
      return { fileName, ndjson, sidecar };
    }
    return { fileName, ndjson };
  });

  const output = generateFieldReport(inputs, mapParsed.data, {
    seed,
    gitCommit: getGitCommit(),
    groundTruthUncertaintyM: gtUncertainty,
    anonymize,
  });

  const outDir = path.dirname(outPath);
  const overlaysDir = path.join(outDir, 'overlays');
  mkdirSync(overlaysDir, { recursive: true });
  writeFileSync(outPath, output.markdown, 'utf-8');

  for (const run of output.runs) {
    writeFileSync(path.join(overlaysDir, run.overlayFileName), run.report.overlaySvg, 'utf-8');
  }

  console.log(`Wrote ${outPath} and ${String(output.runs.length)} SVG overlays in ${overlaysDir}`);
}

main();
