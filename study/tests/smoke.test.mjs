import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ASSIGNMENTS } from '../assignments.js';
import { metricsForRound } from '../metrics.js';
import { validateAnswers } from '../questionnaire.js';

const studyDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const questionnaire = JSON.parse(fs.readFileSync(path.join(studyDir, 'questionnaire.json'), 'utf8'));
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

test('questionnaire preserves skip rules and validates required answers', () => {
  const questions = questionnaire.questions;
  const skipped = validateAnswers(questions, { q1: '0 天（跳至第 5 题）', q5: ['整体步骤'] });
  assert.equal(skipped.q2, null); assert.equal(skipped.q3, null); assert.equal(skipped.q4, null); assert.equal(skipped.q6, null);
  assert.throws(() => validateAnswers(questions, { q1: '0 天（跳至第 5 题）', q5: ['整体步骤', '某一步的具体做法', '可选的实现方案'] }));
  assert.throws(() => validateAnswers(questions, { q1: '0 天（跳至第 5 题）', q5: ['其他'] }));
});

test('local browser sessions persist events and questionnaire on host disk', async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assumption-study-test-'));
  const resultsDir = path.join(dataDir, 'results');
  const accessCode = 'test-access-code';
  const adminCode = 'test-admin-code';
  const errors = { value: '' };
  const serverOptions = { cwd: studyDir, env: { ...process.env, STUDY_HOST: '127.0.0.1', STUDY_PORT: String(port), STUDY_ACCESS_CODE: accessCode, STUDY_ADMIN_CODE: adminCode, STUDY_DATA_DIR: dataDir, STUDY_RESULTS_DIR: resultsDir }, stdio: ['ignore', 'pipe', 'pipe'] };
  let child = spawn(process.execPath, ['server.js'], serverOptions);
  child.stdout.on('data', chunk => { errors.value += chunk.toString(); });
  child.stderr.on('data', chunk => { errors.value += chunk.toString(); });
  try {
    await waitReady(base, child, errors);
    const request = async (route, body, admin = false) => {
      const response = await fetch(`${base}/api/${route}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Study-Code': accessCode, ...(admin ? { 'X-Study-Admin': adminCode } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { response, data: await response.text() };
    };
    assert.equal((await fetch(`${base}/api/config`)).status, 403);
    const started = await request('start', { participant: 'P01', consent: true });
    assert.equal(started.response.status, 200);
    const session = JSON.parse(started.data);
    assert.equal(session.assignment.length, 3);
    assert.equal(session.materials.tasks[0].errorStepId, undefined);
    const identity = { sessionId: session.sessionId, token: session.token };
    assert.equal(fs.existsSync(path.join(dataDir, 'formal', `${session.sessionId}.json`)), true);
    assert.equal((await request('resume', { sessionId: session.sessionId, token: 'wrong' })).response.status, 404);
    assert.equal((await request('event', { ...identity, event: { id: crypto.randomUUID(), round: 0, elapsedMs: 900, type: 'step_open', target: 's1b' } })).response.status, 200);
    const edit = { id: crypto.randomUUID(), round: 0, elapsedMs: 1200, type: 'step_edit_start', target: 's1b' };
    assert.equal((await request('event', { ...identity, event: edit })).response.status, 200);
    assert.equal((await request('event', { ...identity, event: edit })).response.status, 200);
    const steps = session.materials.tasks[0].steps.map(step => ({ ...step, detail: step.id === 's1b' ? '保留空值并跳过' : step.detail }));
    assert.equal((await request('checkpoint', { ...identity, index: 0, elapsedMs: 1200, working: { steps, edges: [], modules: [] } })).response.status, 200);
    assert.equal(JSON.parse((await request('resume', identity)).data).rounds[0].checkpoint.working.steps.length, 4);
    for (let index = 0; index < 3; index++) assert.equal((await request('round', { ...identity, index, durationMs: 130000, steps: index === 0 ? steps : session.materials.tasks[index].steps, edges: [], modules: [], moduleEdges: [] })).response.status, 200);
    assert.equal((await request('finish', { ...identity, detectionRank: 'CAB', impactRank: 'CBA', preference: 'C', manual: [{ F: 1, R: 1, M: 0, valid: '是' }] })).response.status, 200);
    assert.equal((await request('questionnaire', { ...identity, startedAt: new Date().toISOString(), answers: { q1: '0 天（跳至第 5 题）', q5: ['整体步骤'], q6: '' } })).response.status, 200);
    const localRecord = JSON.parse(fs.readFileSync(path.join(dataDir, 'formal', `${session.sessionId}.json`), 'utf8'));
    assert.equal(localRecord.events.length, 2);
    assert.deepEqual(localRecord.questionnaire.answers.q5, ['整体步骤']);
    assert.equal(localRecord.status, 'completed');
    const resultFolder = path.join(resultsDir, 'formal', `P01-${session.sessionId}`);
    assert.deepEqual(fs.readdirSync(resultFolder).sort(), ['events.json', 'metrics.csv', 'questionnaire.csv']);
    assert.match(fs.readFileSync(path.join(resultFolder, 'metrics.csv'), 'utf8'), /firstErrorTargetEditMs/);
    assert.match(fs.readFileSync(path.join(resultFolder, 'questionnaire.csv'), 'utf8'), /整体步骤/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(resultFolder, 'events.json'), 'utf8')).token, undefined);
    assert.equal((await request('questionnaire', { ...identity, answers: { q1: '0 天（跳至第 5 题）', q5: ['整体步骤'] } })).response.status, 200);
    assert.equal((await request('admin/score', { sessionId: session.sessionId, round: 0, F: 1, R: 1, M: 0, valid: '是' }, true)).response.status, 200);
    assert.match(fs.readFileSync(path.join(resultFolder, 'metrics.csv'), 'utf8'), /,1,1,0,/);
    assert.equal((await request('export.csv')).response.status, 403);
    const exportCsv = await request('export.csv', undefined, true);
    assert.equal(exportCsv.response.status, 200);
    assert.equal((await request('questionnaire.csv', undefined, true)).response.status, 200);
    assert.match(exportCsv.data, /firstErrorTargetEditMs/);
    assert.match(exportCsv.data, /1200/);
    const exported = JSON.parse((await request('export.json', undefined, true)).data);
    assert.equal(exported.length, 1);
    assert.equal(exported[0].token, undefined);
    assert.equal(exported[0].events.length, 2);
    const metrics = metricsForRound(exported[0], 0);
    assert.equal(metrics.firstTargetViewMs, 900);
    assert.equal(metrics.firstErrorTargetEditMs, 1200);
    assert.equal(metrics.manualR, 1);
    assert.equal(metrics.detectionRank, 'CAB');
    child.kill(); await new Promise(resolve => child.once('exit', resolve));
    child = spawn(process.execPath, ['server.js'], serverOptions);
    child.stderr.on('data', chunk => { errors.value += chunk.toString(); });
    await waitReady(base, child, errors);
    assert.equal(JSON.parse((await request('resume', identity)).data).status, 'completed');
  } finally {
    child.kill();
    const resolved = path.resolve(dataDir);
    if (resolved.startsWith(path.resolve(os.tmpdir()) + path.sep) && path.basename(resolved).startsWith('assumption-study-test-')) fs.rmSync(resolved, { recursive: true, force: true });
  }
});
