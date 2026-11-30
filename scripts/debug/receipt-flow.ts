import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { processReceipt, type ReceiptProcessing } from '../../apps/mobile/src/receipt-processor';
import { runReceiptAi } from '../../apps/mobile/src/receipt-extraction';
import { receiptTextRows, type RecognizedReceipt } from '../../apps/mobile/src/receipt-text';
import { receiptError, type ReceiptDebugEvent } from '../../apps/mobile/src/receipt-debug';

// Controlled fixtures exercise production orchestration, not native OCR/model accuracy.
const document: RecognizedReceipt = {
  engine: 'apple-vision', width: 420, height: 500,
  lines: ['POCKET CAFE', '2026-11-08', 'Currency: USD', 'Coffee 5.00', 'TOTAL USD 5.00']
    .map((text, i) => ({ text, confidence: .99, bounds: { x: .1, y: i * .08, width: .8, height: .04 } })),
};
const extraction = { title: 'Coffee', detail: 'One coffee', merchant: 'POCKET CAFE', total: '5.00', currency: 'USD', date: '2026-11-08' };
const scenarios = [
  { id: 'valid', name: 'Valid receipt', expected: 'READY', note: 'All extraction and approval checks should pass.' },
  { id: 'shuffled', name: 'Shuffled boxes + noisy text', expected: 'READY', note: 'The LLM input should match parser reading order and exclude low-confidence noise.' },
  { id: 'invalid-date', name: 'Invalid LLM date', expected: 'REVIEW', note: 'Keep title/detail/category; discard model financial proposals and require review.' },
  { id: 'model-error', name: 'Extraction failure', expected: 'REVIEW', note: 'Keep parsed money, leave category blank, and show the extraction error.' },
  { id: 'category-error', name: 'Category failure', expected: 'REVIEW', note: 'Keep extracted title/detail/money; leave category blank and show the category error.' },
  { id: 'ocr-error', name: 'Image decode failure', expected: 'FAILED', note: 'Stop before inference; do not create an expense draft.' },
] as const;
const escape = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const json = (value: unknown) => escape(JSON.stringify(value, null, 2));

async function run(scenario: typeof scenarios[number]) {
  const events: ReceiptDebugEvent[] = [];
  const started = performance.now();
  const debug = (stage: string, data: unknown) => events.push({ stage, elapsedMs: Math.round(performance.now() - started), data });
  let calls = 0;
  let result: ReceiptProcessing | undefined;
  let error: string | undefined;
  const ocr: RecognizedReceipt = scenario.id === 'shuffled' ? {
    ...document,
    lines: [document.lines[4], { ...document.lines[0], text: 'NOISE TOTAL USD 999.00', confidence: .2 }, ...document.lines.slice(0, 4).reverse()],
  } : document;
  try {
    result = await processReceipt({ id: scenario.id, uri: 'fixture://receipt', name: scenario.name, mime: 'image/png' }, {
      recognize: async () => {
        if (scenario.id === 'ocr-error') throw Error('Simulated image decode failure');
        return ocr;
      },
      classify: (recognized, draft) => runReceiptAi(recognized, draft, ['Food & drinks', 'Other'], async () => {
        calls++;
        if (scenario.id === 'model-error') throw Error('Simulated context window failure');
        if (scenario.id === 'category-error' && calls === 2) throw Error('Simulated category inference failure');
        return calls === 1 ? JSON.stringify({ ...extraction, date: scenario.id === 'invalid-date' ? 'yesterday' : extraction.date }) : '{"category":"c0"}';
      }, undefined, undefined, debug),
    }, debug);
  } catch (failure) {
    error = receiptError(failure);
  }
  const outcome = error ? 'FAILED' : result?.needsReview ? 'REVIEW' : 'READY';
  const checks = [
    { name: 'Expected outcome', pass: outcome === scenario.expected },
    { name: 'No money corruption', pass: result ? result.result.amount === 5 && result.result.currency === 'USD' : scenario.id === 'ocr-error' },
  ];
  if (['invalid-date', 'category-error'].includes(scenario.id))
    checks.push({ name: 'Summary preserved', pass: result?.result.title === extraction.title && result.result.detail === extraction.detail });
  if (scenario.id === 'invalid-date')
    checks.push({ name: 'Model financial proposals cleared', pass: result?.audit.extraction?.total === '' && result.audit.extraction.currency === '' && result.audit.extraction.date === '' });
  if (scenario.id === 'shuffled') {
    const input = events.find(event => event.stage === 'extraction:input')?.data as { role: string; content: string }[] | undefined;
    checks.push({ name: 'LLM receives clean parser reading order', pass: input?.[1].content === receiptTextRows(document).join('\n') });
  }
  const failureStage = scenario.id === 'ocr-error' ? 'ocr:error' : scenario.id === 'model-error' ? 'extraction:error' : scenario.id === 'category-error' ? 'category:error' : undefined;
  if (failureStage)
    checks.push({ name: 'Failure stage retained', pass: events.some(event => event.stage === failureStage) });
  if (scenario.id === 'model-error' || scenario.id === 'category-error')
    checks.push({ name: 'No invented category', pass: result?.result.category === '' });
  checks.push({ name: 'Expected inference calls', pass: calls === (scenario.id === 'ocr-error' ? 0 : scenario.id === 'model-error' ? 1 : 2) });
  return { ...scenario, outcome, passed: checks.every(check => check.pass), checks, result, error, calls, events };
}

async function main() {
  const cases = [];
  for (const scenario of scenarios) cases.push(await run(scenario));
  const passed = cases.filter(item => item.passed).length;
  const report = { generatedAt: new Date().toISOString(), inputs: 'Controlled OCR and model responses; no actual photo/native inference', ledgerWrites: 0, passed, total: cases.length, cases };
  const cards = cases.map(item => {
    const fields = item.result?.result;
    const failure = item.events.find(event => event.stage.endsWith(':error'));
    const origin = item.events.some(event => event.stage === 'extraction:validated') ? 'LLM summary + validated financial draft' : fields ? 'OCR parser fallback; LLM extraction unavailable' : 'No draft';
    const rows = fields ? Object.entries({ Title: fields.title || fields.merchant, Detail: fields.detail || '(none)', Merchant: fields.merchant, Amount: `${fields.currency} ${fields.amount.toFixed(2)}`, Date: fields.date, Category: fields.category || '(not classified)' }).map(([name, value]) => `<tr><th>${name}</th><td>${escape(value)}</td></tr>`).join('') : '<tr><td>No output draft: OCR failed.</td></tr>';
    const stages = [
      ['OCR', item.events.some(event => event.stage === 'ocr') ? 'done' : 'failed'],
      ['Extraction', item.events.some(event => event.stage === 'extraction:validated') ? 'done' : item.calls ? 'failed' : 'skipped'],
      ['Category', item.events.some(event => event.stage === 'category:validated') ? 'done' : item.calls > 1 ? 'failed' : 'skipped'],
      ['Validation', item.result ? item.result.needsReview ? 'review' : 'passed' : 'skipped'],
    ];
    return `<article id="${item.id}" data-outcome="${item.outcome}"><header><h2>${escape(item.name)}</h2><span class="badge ${item.outcome.toLowerCase()}">${item.outcome}</span></header><p>${escape(item.note)}</p><div class="stages">${stages.map(([name, status]) => `<span>${name}: <b>${status}</b></span>`).join('')}</div><h3>Final output draft</h3><table>${rows}</table><p><b>Source:</b> ${escape(origin)}</p><p><b>Decision:</b> ${escape(item.error || item.result?.audit.reason || 'All checks passed; eligible for automatic import in normal mode.')}</p>${failure ? `<p class="error"><b>Failed stage:</b> ${escape(failure.stage)}<br>${escape(failure.data)}</p>` : ''}<p><b>Ledger:</b> nothing added. ${item.result?.audit.approved ? 'Approval checks passed.' : 'Manual review or retry required.'}</p><h3>Regression checks: ${item.passed ? 'PASS' : 'FAIL'}</h3><ul>${item.checks.map(check => `<li>${check.pass ? 'PASS' : 'FAIL'} — ${escape(check.name)}</li>`).join('')}</ul><details><summary>Raw output + processing trace</summary><pre>${json({ result: item.result, error: item.error, events: item.events })}</pre></details></article>`;
  }).join('');
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt debug results</title><style>body{font:16px system-ui;background:#f5f7fa;color:#17212b;max-width:1020px;margin:24px auto;padding:16px}h1,h2{margin:0}h2{font-size:21px}article{background:white;border:1px solid #ccd4dc;border-radius:12px;padding:22px;margin:20px 0}header{display:flex;justify-content:space-between;gap:12px;align-items:center}.badge{padding:6px 12px;border-radius:20px;font-weight:700}.ready{background:#d5f4df;color:#12552b}.review{background:#fff0bf;color:#654800}.failed{background:#ffe0e0;color:#8a1c1c}.stages{display:flex;flex-wrap:wrap;gap:14px;padding:12px;background:#f0f3f6}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd;overflow-wrap:anywhere}th{width:110px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;background:#f0f3f6;padding:14px}summary{cursor:pointer;font-weight:600}.error{color:#8a1c1c}a{color:#155a94}.notice{padding:16px;border-left:4px solid #155a94;background:#e9f2fa}</style><h1>Receipt debug results</h1><p class="notice"><b>FIXTURE RUN — ${passed}/${cases.length} regression cases passed.</b><br>Controlled OCR and LLM responses; no actual photo recognition or model inference. This checks production flow and validation. Zero ledger writes.</p><p>Generated ${escape(report.generatedAt)}</p><nav>${cases.map(item => `<a href="#${item.id}">${escape(item.name)}</a>`).join(' · ')}</nav>${cards}</html>`;
  const directory = resolve('.tools/receipt-debug');
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'report.html'), html);
  await writeFile(resolve(directory, 'results.json'), JSON.stringify(report, null, 2));
  console.table(cases.map(item => ({ Case: item.name, Result: item.outcome, Checks: item.passed ? 'PASS' : 'FAIL', Category: item.result?.result.category || '—', Amount: item.result ? `${item.result.result.currency} ${item.result.result.amount.toFixed(2)}` : '—', Error: item.error || item.events.find(event => event.stage.endsWith(':error'))?.data || '' })));
  console.log(`${passed}/${cases.length} cases passed. Report: ${resolve(directory, 'report.html')}`);
  if (passed !== cases.length) process.exitCode = 1;
}
void main();
