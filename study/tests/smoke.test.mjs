import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ASSIGNMENTS } from '../assignments.js';
import { metricsForRound } from '../metrics.js';

const studyDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
function freePort() { return new Promise((resolve, reject) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); }); server.on('error', reject); }); }
async function waitReady(base, child, errors) {
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`study server exited: ${errors.value}`);
    try { const response = await fetch(`${base}/api/health`); if (response.ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`study server did not start: ${errors.value}`);
}

test('assignments balance interface, task and order', () => {
  const rows = Object.values(ASSIGNMENTS);
  assert.equal(rows.length, 9);
  for (const row of rows) { assert.equal(new Set(row.map(([mode]) => mode)).size, 3); assert.equal(new Set(row.map(([, task]) => task)).size, 3); }
  for (const mode of 'ABC') for (const task of '123') assert.equal(rows.flat().filter(pair => pair[0] === mode && pair[1] === task).length, 3);
  for (const mode of 'ABC') for (const index of [0, 1, 2]) assert.equal(rows.filter(row => row[index][0] === mode).length, 3);
});

test('local study server records target edits and protects export', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assumption-study-test-'));
  const accessCode = 'test-access-code';
  const adminCode = 'test-admin-code';
  const errors = { value: '' };
  const child = spawn(process.execPath, ['server.js'], { cwd: studyDir, env: { ...process.env, STUDY_HOST: '127.0.0.1', STUDY_PORT: String(port), STUDY_ACCESS_CODE: accessCode, STUDY_ADMIN_CODE: adminCode, STUDY_DATA_DIR: dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { errors.value += chunk.toString(); });
  child.stderr.on('data', chunk => { errors.value += chunk.toString(); });
  try {
    await waitReady(base, child, errors);
    const request = async (route, body, admin = false) => {
      const response = await fetch(`${base}/api/${route}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Study-Code': accessCode, ...(admin ? { 'X-Study-Admin': adminCode } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { response, data: await response.text() };
    };
    assert.equal((await fetch(`${base}/api/config`)).status, 403);
    const started = await request('start', { participant: 'P01' });
    assert.equal(started.response.status, 200);
    const session = JSON.parse(started.data);
    assert.equal(session.assignment.length, 3);
    assert.equal(session.materials.tasks[0].errorStepId, undefined);
    assert.equal((await request('event', { sessionId: session.sessionId, event: { round: 0, elapsedMs: 900, type: 'step_open', target: 's1b' } })).response.status, 200);
    assert.equal((await request('event', { sessionId: session.sessionId, event: { round: 0, elapsedMs: 1200, type: 'step_edit_start', target: 's1b' } })).response.status, 200);
    const steps = session.materials.tasks[0].steps.map(step => ({ ...step, detail: step.id === 's1b' ? '保留空值并跳过' : step.detail }));
    assert.equal((await request('round', { sessionId: session.sessionId, index: 0, durationMs: 130000, steps, edges: [], modules: [], moduleEdges: [] })).response.status, 200);
    assert.equal((await request('finish', { sessionId: session.sessionId, detectionRank: 'CAB', impactRank: 'CBA', preference: 'C', manual: [{ F: 1, R: 1, M: 0, valid: '是' }] })).response.status, 200);
    assert.equal((await request('export.csv')).response.status, 403);
    const exportCsv = await request('export.csv', undefined, true);
    assert.equal(exportCsv.response.status, 200);
    assert.match(exportCsv.data, /firstErrorTargetEditMs/);
    assert.match(exportCsv.data, /1200/);
    const exported = JSON.parse((await request('export.json', undefined, true)).data);
    assert.equal(exported.length, 1);
    const metrics = metricsForRound(exported[0], 0);
    assert.equal(metrics.firstTargetViewMs, 900);
    assert.equal(metrics.firstErrorTargetEditMs, 1200);
    assert.equal(metrics.manualR, 1);
    assert.equal(metrics.detectionRank, 'CAB');
  } finally {
    child.kill();
    const resolved = path.resolve(dataDir);
    if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith('assumption-study-test-')) fs.rmSync(resolved, { recursive: true, force: true });
  }
});
