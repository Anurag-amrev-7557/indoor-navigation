#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseVenueMap } from '@indoor-nav/core';
import { evaluateLog } from './evaluator.js';

function main(): void {
  const args = process.argv.slice(2);
  const logPath = args[0];
  const mapPath = args[1];

  if (logPath === undefined || mapPath === undefined) {
    console.error('Usage: eval-log <log.ndjson> <map.json> [--seed n]');
    process.exit(1);
  }

  let seed = 1;
  const seedIdx = args.indexOf('--seed');
  if (seedIdx !== -1 && args[seedIdx + 1] !== undefined) {
    seed = Number(args[seedIdx + 1]);
  }

  const ndjson = readFileSync(logPath, 'utf-8');
  const mapRaw = JSON.parse(readFileSync(mapPath, 'utf-8')) as unknown;
  const mapParsed = parseVenueMap(mapRaw);
  if (!mapParsed.success) {
    console.error(`Invalid map JSON: ${mapParsed.error.message}`);
    process.exit(1);
  }

  const report = evaluateLog(ndjson, mapParsed.data, seed);

  console.log(`=== Evaluation Report (${path.basename(logPath)}) ===`);
  console.log(
    `Steps: detected=${String(report.detectedSteps)}, expected=${String(report.expectedSteps)} (${report.expectedDistanceM.toFixed(1)} m route), strideScale=${report.strideCalibrationFactor.toFixed(3)}`,
  );
  console.log(`PDR-only wall crossings: ${String(report.pdrOnly.wallCrossings)}`);
  console.log('Ablation (checkpoint median / p90 error):');
  console.log(
    `  PDR only:      median=${report.pdrOnly.medianErrorM.toFixed(2)} m, p90=${report.pdrOnly.p90ErrorM.toFixed(2)} m`,
  );
  console.log(
    `  PDR + map:     median=${report.pdrPlusMap.medianErrorM.toFixed(2)} m, p90=${report.pdrPlusMap.p90ErrorM.toFixed(2)} m`,
  );
  console.log(
    `  PDR + map +QR: median=${report.pdrPlusMapPlusQr.medianErrorM.toFixed(2)} m, p90=${report.pdrPlusMapPlusQr.p90ErrorM.toFixed(2)} m`,
  );

  if (report.pdrPlusMapPlusQr.checkpointErrors.length > 0) {
    console.log('Per-checkpoint errors (PDR + map + QR):');
    for (const cp of report.pdrPlusMapPlusQr.checkpointErrors) {
      console.log(`  t=${cp.t.toFixed(1)}s [${cp.label}]: ${cp.errorM.toFixed(2)} m`);
    }
  }

  const base = logPath.replace(/\.ndjson$/i, '');
  const csvPath = `${base}.path.csv`;
  const svgPath = `${base}.overlay.svg`;
  writeFileSync(csvPath, report.pathCsv, 'utf-8');
  writeFileSync(svgPath, report.overlaySvg, 'utf-8');
  console.log(`Wrote ${csvPath} and ${svgPath}`);
}

main();
