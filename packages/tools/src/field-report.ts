import { parseReplayLog } from '@indoor-nav/core';
import type { VenueMap } from '@indoor-nav/core';
import { evaluateLog } from './evaluator.js';
import type { EvaluationReport } from './evaluator.js';

/**
 * Optional `.meta.json` sidecar accompanying a field-test `.ndjson` log.
 */
export interface RunMetadataSidecar {
  tester?: string;
  notes?: string;
  qrSpacingM?: number;
  plannedRoute?: string;
  outcomeTags?: string[];
}

/**
 * Input bundle for one field-test run.
 */
export interface FieldRunInput {
  fileName: string;
  ndjson: string;
  sidecar?: RunMetadataSidecar;
}

/**
 * Options for `generateFieldReport`.
 */
export interface FieldReportOptions {
  seed?: number;
  gitCommit?: string;
  toolVersion?: string;
  groundTruthUncertaintyM?: number;
  anonymize?: boolean;
}

/**
 * Evaluated run record plus SVG overlay output.
 */
export interface EvaluatedFieldRun {
  fileName: string;
  overlayFileName: string;
  deviceModel: string;
  tester: string;
  carryMode: string;
  route: string;
  qrSpacingLabel: string;
  outcomeTags: string;
  report: EvaluationReport;
}

/**
 * Complete output of `generateFieldReport`.
 */
export interface FieldReportOutput {
  markdown: string;
  runs: EvaluatedFieldRun[];
  falseArrivals: number;
  arrivalDisagreements: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx] ?? 0;
}

function formatErrorStats(values: readonly number[]): string {
  const n = values.length;
  if (n === 0) return 'n/a (n=0)';
  const sorted = [...values].sort((a, b) => a - b);
  const med = percentile(sorted, 0.5).toFixed(2);
  if (n < 5) {
    const min = (sorted[0] ?? 0).toFixed(2);
    const max = (sorted[sorted.length - 1] ?? 0).toFixed(2);
    return `median ${med} m, min..max ${min}..${max} m (n=${String(n)})`;
  }
  const p90 = percentile(sorted, 0.9).toFixed(2);
  return `median ${med} m, p90 ${p90} m (n=${String(n)})`;
}

function formatBool(val: boolean | null): string {
  if (val === null) return 'n/a';
  return val ? 'yes' : 'no';
}

function buildGroupTable(title: string, groups: Map<string, number[]>): string {
  const rows: string[] = [`### ${title}`, '', '| Group | Checkpoint Error |', '| :--- | :--- |'];
  for (const [key, errs] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push(`| ${key} | ${formatErrorStats(errs)} |`);
  }
  rows.push('');
  return rows.join('\n');
}

/**
 * Aggregates evaluation results across a directory of field-test logs and produces
 * a Markdown report with per-run SVG overlay references.
 */
export function generateFieldReport(
  inputs: readonly FieldRunInput[],
  map: VenueMap,
  options?: FieldReportOptions,
): FieldReportOutput {
  const seed = options?.seed ?? 1;
  const gtUncertainty = options?.groundTruthUncertaintyM ?? 0.3;
  const gitCommit = options?.gitCommit ?? 'unknown';
  const toolVersion = options?.toolVersion ?? '0.1.0';
  const anonymize = options?.anonymize ?? false;

  const testerMap = new Map<string, string>();
  const resolveTester = (raw: string | undefined): string => {
    const name = raw !== undefined && raw.trim().length > 0 ? raw.trim() : 'unspecified';
    if (!anonymize || name === 'unspecified') return name;
    let alias = testerMap.get(name);
    if (alias === undefined) {
      alias = `T${String(testerMap.size + 1)}`;
      testerMap.set(name, alias);
    }
    return alias;
  };

  const runs: EvaluatedFieldRun[] = [];
  for (const input of [...inputs].sort((a, b) => a.fileName.localeCompare(b.fileName))) {
    const parsed = parseReplayLog(input.ndjson);
    const report = evaluateLog(input.ndjson, map, {
      seed,
      groundTruthUncertaintyM: gtUncertainty,
    });
    const base = input.fileName.replace(/\.ndjson$/i, '');
    runs.push({
      fileName: input.fileName,
      overlayFileName: `${base}.overlay.svg`,
      deviceModel: parsed.header.deviceModel || 'unknown',
      tester: resolveTester(input.sidecar?.tester),
      carryMode: parsed.header.carryMode ?? 'unspecified',
      route: input.sidecar?.plannedRoute ?? 'unspecified',
      qrSpacingLabel:
        input.sidecar?.qrSpacingM !== undefined
          ? `${String(input.sidecar.qrSpacingM)} m`
          : 'unspecified',
      outcomeTags:
        input.sidecar?.outcomeTags !== undefined && input.sidecar.outcomeTags.length > 0
          ? input.sidecar.outcomeTags.join(', ')
          : '—',
      report,
    });
  }

  const allCpErrors = runs.flatMap((r) =>
    r.report.pdrPlusMapPlusQr.checkpointErrors.map((c) => c.errorM),
  );
  const pdrOnlyErrors = runs.flatMap((r) => r.report.pdrOnly.checkpointErrors.map((c) => c.errorM));
  const pdrMapErrors = runs.flatMap((r) =>
    r.report.pdrPlusMap.checkpointErrors.map((c) => c.errorM),
  );
  const pdrOnlyWallCrossings = runs.reduce((s, r) => s + r.report.pdrOnly.wallCrossings, 0);

  const gtArrivedRuns = runs.filter((r) => r.report.groundTruthArrived !== null);
  const gtArrivedYes = gtArrivedRuns.filter((r) => r.report.groundTruthArrived === true).length;
  const appArrivedRuns = runs.filter((r) => r.report.appDeclaredArrived !== null);
  const appArrivedYes = appArrivedRuns.filter((r) => r.report.appDeclaredArrived === true).length;

  const falseArrivals = runs.filter(
    (r) => r.report.appDeclaredArrived === true && r.report.groundTruthArrived === false,
  ).length;
  const arrivalDisagreements = runs.filter(
    (r) =>
      r.report.appDeclaredArrived !== null &&
      r.report.groundTruthArrived !== null &&
      r.report.appDeclaredArrived !== r.report.groundTruthArrived,
  ).length;

  const byDevice = new Map<string, number[]>();
  const byTester = new Map<string, number[]>();
  const byCarry = new Map<string, number[]>();
  const bySpacing = new Map<string, number[]>();

  for (const r of runs) {
    const errs = r.report.pdrPlusMapPlusQr.checkpointErrors.map((c) => c.errorM);
    const pushAll = (m: Map<string, number[]>, k: string): void => {
      const list = m.get(k) ?? [];
      list.push(...errs);
      m.set(k, list);
    };
    pushAll(byDevice, r.deviceModel);
    pushAll(byTester, r.tester);
    pushAll(byCarry, r.carryMode);
    pushAll(bySpacing, r.qrSpacingLabel);
  }

  const worst3 = [...runs]
    .sort((a, b) => b.report.pdrPlusMapPlusQr.medianErrorM - a.report.pdrPlusMapPlusQr.medianErrorM)
    .slice(0, 3);

  const lines: string[] = [
    `# IndoorNav Field-Test Report (${map.name})`,
    '',
    `- **Git commit**: \`${gitCommit}\` | **Tool version**: \`${toolVersion}\` | **Seed**: \`${String(seed)}\``,
    `- **Parameter set**: \`defaults (particleCount=400, stepLengthNoiseRel=0.10, stepHeadingNoiseDeg=6, biasRandomWalkDeg=1.5, anchorHeadingStdDeg=8, compassGain=0.02)\``,
    `- **Assumed ground-truth checkpoint uncertainty**: \`±${gtUncertainty.toFixed(2)} m\``,
    '',
    '## Worst 3 Runs',
    '',
    ...worst3.map(
      (r, idx) =>
        `${String(idx + 1)}. **${r.fileName}** — median ${r.report.pdrPlusMapPlusQr.medianErrorM.toFixed(2)} m ([overlay](./overlays/${r.overlayFileName}))`,
    ),
    '',
    '## Aggregate Summary',
    '',
    `- **Total runs**: \`n=${String(runs.length)}\``,
    `- **Ground-truth arrived**: ${gtArrivedRuns.length > 0 ? `${String(gtArrivedYes)}/${String(gtArrivedRuns.length)} (${((100 * gtArrivedYes) / gtArrivedRuns.length).toFixed(0)}%)` : 'n/a (n=0)'}`,
    `- **App-declared arrived**: ${appArrivedRuns.length > 0 ? `${String(appArrivedYes)}/${String(appArrivedRuns.length)} (${((100 * appArrivedYes) / appArrivedRuns.length).toFixed(0)}%)` : 'n/a (n=0)'}`,
    `- **False arrivals (app=yes, truth=no)**: \`${String(falseArrivals)}\` | **Total disagreements**: \`${String(arrivalDisagreements)}\``,
    `- **Overall checkpoint error (PDR + map + QR)**: ${formatErrorStats(allCpErrors)}`,
    '',
    buildGroupTable('By Device', byDevice),
    buildGroupTable('By Tester', byTester),
    buildGroupTable('By Carry Mode', byCarry),
    buildGroupTable('By QR Spacing', bySpacing),
    '## 3-Way Ablation on Field Logs',
    '',
    '| Variant | Checkpoint Error | PDR-Only Wall Crossings |',
    '| :--- | :--- | ---: |',
    `| PDR only | ${formatErrorStats(pdrOnlyErrors)} | ${String(pdrOnlyWallCrossings)} |`,
    `| PDR + map | ${formatErrorStats(pdrMapErrors)} | 0 |`,
    `| PDR + map + QR | ${formatErrorStats(allCpErrors)} | 0 |`,
    '',
    '## Per-Run Results',
    '',
    '| File | Device | Tester | Carry | Route | GT Arr | App Arr | Outcome Tags | Dur (s) | Err (med / p90 or min..max) | Steps (det/exp) | Scans | Reroutes | Max Jump (m) | Stuck | Overlay |',
    '| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- | ---: | :--- | :---: | :---: | :---: | ---: | :---: | :--- |',
  ];

  for (const r of runs) {
    const m = r.report.pdrPlusMapPlusQr;
    const errSummary = formatErrorStats(m.checkpointErrors.map((c) => c.errorM));
    const scans = r.report.scansUsed !== null ? String(r.report.scansUsed) : 'n/a';
    const reroutes = r.report.reroutes !== null ? String(r.report.reroutes) : 'n/a';
    lines.push(
      `| ${r.fileName} | ${r.deviceModel} | ${r.tester} | ${r.carryMode} | ${r.route} | ${formatBool(r.report.groundTruthArrived)} | ${formatBool(r.report.appDeclaredArrived)} | ${r.outcomeTags} | ${r.report.durationSec.toFixed(1)} | ${errSummary} | ${String(r.report.detectedSteps)}/${String(r.report.expectedSteps)} | ${scans} | ${reroutes} | ${r.report.maxSingleStepJumpM.toFixed(2)} | ${r.report.stuckDetected ? 'yes' : 'no'} | [SVG](./overlays/${r.overlayFileName}) |`,
    );
  }
  lines.push('');

  return {
    markdown: lines.join('\n'),
    runs,
    falseArrivals,
    arrivalDisagreements,
  };
}
