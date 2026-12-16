import { writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { audit } from '../src/audit.js';
import { scenarios } from '../src/scenarios.js';

const runs = [];
for (const input of scenarios) {
  const result = await audit(input, PGlite);
  runs.push({ input, result });
  console.log(input.name);
  for (const report of result.reports) {
    console.log(`  ${report.title}: ${report.before.value ?? report.before.error.code} → ${report.after.value ?? report.after.error.code} (${report.outcome})`);
    for (const candidate of report.candidates) {
      console.log(`    ${candidate.title}: ${candidate.result.value ?? candidate.result.error.code}; ${candidate.accepted ? 'прошёл' : 'отклонён'}`);
    }
  }
}
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify({ runs }, null, 2) + '\n');
