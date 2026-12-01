import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ASSIGNMENTS, getAssignment } from './assignments.js';
import { CSV_COLUMNS, csvCell, metricsForRound } from './metrics.js';
import { validateAnswers } from './questionnaire.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const dataDir = process.env.STUDY_DATA_DIR || path.join(root, 'data');
const resultsDir = process.env.STUDY_RESULTS_DIR || path.join(root, '..', 'results');
const materialsFile = path.join(root, 'materials.json');
const questionnaire = JSON.parse(fs.readFileSync(path.join(root, 'questionnaire.json'), 'utf8'));
const demoVersion = 'study-2';
const host = process.env.STUDY_HOST || '127.0.0.1';
const port = Number(process.env.STUDY_PORT || 4273);
const accessCode = process.env.STUDY_ACCESS_CODE || crypto.randomBytes(12).toString('hex');
const adminCode = process.env.STUDY_ADMIN_CODE || crypto.randomBytes(16).toString('hex');
const launcherPid = Number(process.env.STUDY_LAUNCHER_PID || 0);
const runId = process.env.STUDY_RUN_ID || crypto.randomUUID();
const sessions = new Map();
fs.mkdirSync(dataDir, { recursive: true });
for (const kind of ['formal', 'test']) fs.mkdirSync(path.join(dataDir, kind), { recursive: true });

function validateMaterials(data) {
  if (!data || !Array.isArray(data.tasks) || data.tasks.length !== 3) throw new Error('materials.json 必须包含三个任务');
  const taskIds = new Set();
  for (const task of data.tasks) {
    if (!/^[123]$/.test(task.id) || taskIds.has(task.id)) throw new Error('任务 id 必须为 1、2、3 且不重复');
    taskIds.add(task.id);
    if (typeof task.title !== 'string' || typeof task.requirement !== 'string' || !task.title || !task.requirement) throw new Error(`任务 ${task.id} 缺少标题或需求`);
    if (!Array.isArray(task.steps) || task.steps.length < 3 || !Array.isArray(task.modules) || !Array.isArray(task.edges) || !Array.isArray(task.options)) throw new Error(`任务 ${task.id} 的计划结构不完整`);
    const stepIds = new Set(task.steps.map(step => step.id));
    if (stepIds.size !== task.steps.length || !stepIds.has(task.errorStepId) || !stepIds.has(task.correctStepId)) throw new Error(`任务 ${task.id} 的步骤或答案键无效`);
    if (task.steps.some(step => !step.title || !step.detail) || task.modules.some(module => !module.title || !module.stepIds?.every(id => stepIds.has(id)))) throw new Error(`任务 ${task.id} 有空白步骤或模块引用`);
    if (task.edges.some(edge => !Array.isArray(edge) || edge.length !== 2 || !edge.every(id => stepIds.has(id)))) throw new Error(`任务 ${task.id} 的连线无效`);
    if (task.options.some(option => !option.title || !option.impact || !stepIds.has(option.applyStepId))) throw new Error(`任务 ${task.id} 的方案无效`);
  }
  return data;
}

function loadMaterials() { return validateMaterials(JSON.parse(fs.readFileSync(materialsFile, 'utf8'))); }
function publicMaterials(materials) {
  return { version: materials.version, tasks: materials.tasks.map(({ errorStepId, correctStepId, ...task }) => task) };
}
function send(res, status, body, type = 'application/json; charset=utf-8') {
  const content = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(content);
}
function fail(res, status, message) { send(res, status, { error: message }); }
function authorized(req, url) { return req.headers['x-study-code'] === accessCode || url.searchParams.get('code') === accessCode; }
function local(req) { return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress); }
async function bodyJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 250000) throw new Error('请求数据过大');
  }
  return JSON.parse(text || '{}');
}
function save(session) {
  const target = path.join(dataDir, session.participant.startsWith('TEST') ? 'test' : 'formal', `${session.id}.json`);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(session, null, 2), 'utf8');
  fs.renameSync(temp, target);
}
function findSession(input) {
  const session = sessions.get(String(input.sessionId || ''));
  if (!session || session.token !== input.token) return null;
  return session;
}
function allSessions() {
  const results = [];
  for (const dir of [dataDir, path.join(dataDir, 'formal'), path.join(dataDir, 'test')]) {
    for (const name of fs.readdirSync(dir)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      try { results.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); } catch { /* keep other sessions exportable */ }
    }
  }
  return results.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
for (const session of allSessions()) sessions.set(session.id, session);
function adminAllowed(req) { return local(req) && req.headers['x-study-admin'] === adminCode; }
function exportCsv(res, filename, columns, rows) {
  const csv = csvText(columns, rows);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return send(res, 200, csv, 'text/csv; charset=utf-8');
}
const QUESTIONNAIRE_COLUMNS = ['participant','sessionId','status','startedAt','submittedAt','questionnaireVersion','q1','q2','q3','q3Other','q4','q4Other','q5','q5Other','q6'];
function csvText(columns, rows) { return '\uFEFF' + [columns.join(','), ...rows.map(row => columns.map(column => csvCell(row[column])).join(','))].join('\r\n'); }
function questionnaireRow(session) {
  return { participant: session.participant, sessionId: session.id, status: session.status, startedAt: session.questionnaire?.startedAt || '', submittedAt: session.questionnaire?.submittedAt || '', questionnaireVersion: session.questionnaire?.version || '', ...session.questionnaire?.answers, q5: session.questionnaire?.answers?.q5?.join(' | ') || '' };
}
function writeResultFiles(session) {
  if (!session.questionnaire) return;
  const folder = path.join(resultsDir, session.participant.startsWith('TEST') ? 'test' : 'formal', `${session.participant}-${session.id}`);
  fs.mkdirSync(folder, { recursive: true });
  const files = {
    'metrics.csv': csvText(CSV_COLUMNS, session.assignment.map((_, index) => metricsForRound(session, index))),
    'questionnaire.csv': csvText(QUESTIONNAIRE_COLUMNS, [questionnaireRow(session)]),
    'events.json': JSON.stringify((({ token, ...record }) => record)(session), null, 2),
  };
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(folder, name), temp = `${target}.tmp`;
    fs.writeFileSync(temp, content, 'utf8'); fs.renameSync(temp, target);
  }
}
for (const session of sessions.values()) if (session.questionnaire) {
  try { writeResultFiles(session); } catch (error) { console.error('Result recovery failed:', error); }
}
const staticFiles = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/dialog.css': ['dialog.css', 'text/css; charset=utf-8'],
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, runId, apiCalls: false });
    if (staticFiles[url.pathname] && req.method === 'GET') {
      const [file, type] = staticFiles[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(publicDir, file), 'utf8'), type);
    }
    if (!url.pathname.startsWith('/api/')) return fail(res, 404, '页面不存在');
    if (!authorized(req, url)) return fail(res, 403, '访问码无效，请使用本次启动窗口的完整链接');
    if (url.pathname === '/api/config' && req.method === 'GET') {
      const materials = loadMaterials();
      return send(res, 200, { version: materials.version, demoVersion, participants: Object.keys(ASSIGNMENTS), assignments: ASSIGNMENTS, questionnaire });
    }
    if (url.pathname === '/api/start' && req.method === 'POST') {
      const input = await bodyJson(req);
      const participant = String(input.participant || '').trim().toUpperCase();
      const assignment = getAssignment(participant);
      if (!assignment) return fail(res, 400, '请选择 P01–P09；测试请使用 TEST');
      const materials = loadMaterials();
      const id = crypto.randomUUID();
      if (input.consent !== true) return fail(res, 400, '开始前需取得匿名记录同意');
      const token = crypto.randomBytes(24).toString('hex');
      const session = { id, token, participant, assignment, materials, demoVersion, startedAt: new Date().toISOString(), events: [], rounds: [{}, {}, {}], comparison: null, questionnaire: null, finishedAt: null, status: 'active' };
      sessions.set(id, session);
      save(session);
      return send(res, 200, { sessionId: id, token, assignment, materials: publicMaterials(materials), questionnaire });
    }
    if (url.pathname === '/api/resume' && req.method === 'POST') {
      const session = findSession(await bodyJson(req));
      if (!session) return fail(res, 404, '会话不存在或恢复码无效');
      return send(res, 200, { sessionId: session.id, participant: session.participant, assignment: session.assignment, materials: publicMaterials(session.materials), questionnaire, rounds: session.rounds, comparison: session.comparison, survey: session.questionnaire, status: session.status });
    }
    if (url.pathname === '/api/event' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = findSession(input);
      if (!session) return fail(res, 404, '实验会话不存在；请重新开始');
      const event = input.event;
      if (!event || !/^[a-f0-9-]{36}$/.test(event.id || '') || !Number.isInteger(event.round) || event.round < 0 || event.round > 2 || !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0 || event.elapsedMs > 600000 || !/^[a-z_]{2,32}$/.test(event.type) || session.events.length >= 5000) return fail(res, 400, '事件格式无效');
      if (session.events.some(item => item.id === event.id)) return send(res, 200, { ok: true, duplicate: true });
      session.events.push({ id: event.id, at: new Date().toISOString(), clientAt: String(event.clientAt || ''), round: event.round, elapsedMs: Math.round(event.elapsedMs), type: event.type, target: String(event.target || '').slice(0, 80), value: String(event.value || '').slice(0, 2000), before: event.before ?? null, after: event.after ?? null, source: event.source === 'system' ? 'system' : 'user' });
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/round' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = findSession(input);
      if (!session) return fail(res, 404, '实验会话不存在');
      const index = Number(input.index);
      if (!Number.isInteger(index) || index < 0 || index > 2 || !Array.isArray(input.steps) || input.steps.length > 20 || !Array.isArray(input.edges) || input.edges.length > 40) return fail(res, 400, '轮次数据无效');
      session.rounds[index] = { ...session.rounds[index], startedAt: input.startedAt || session.rounds[index].startedAt || '', durationMs: Math.max(0, Math.min(600000, Math.round(Number(input.durationMs) || 0))), steps: input.steps.map(step => ({ id: String(step.id || '').slice(0, 80), title: String(step.title || '').slice(0, 200), detail: String(step.detail || '').slice(0, 2000) })), edges: input.edges.map(edge => ({ from: String(edge.from || '').slice(0, 80), to: String(edge.to || '').slice(0, 80), fromSide: edge.fromSide === 'left' ? 'left' : 'right', toSide: edge.toSide === 'right' ? 'right' : 'left' })), modules: Array.isArray(input.modules) ? input.modules.map(module => ({ id: String(module.id || '').slice(0, 80), title: String(module.title || '').slice(0, 200), stepIds: Array.isArray(module.stepIds) ? module.stepIds.map(id => String(id).slice(0, 80)) : [] })) : [], moduleEdges: Array.isArray(input.moduleEdges) ? input.moduleEdges : [], completedAt: new Date().toISOString() };
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/checkpoint' && req.method === 'POST') {
      const input = await bodyJson(req), session = findSession(input), index = Number(input.index);
      if (!session || !Number.isInteger(index) || index < 0 || index > 2 || session.rounds[index].completedAt) return fail(res, 400, '检查点无效');
      if (!input.working || !Array.isArray(input.working.steps) || !Array.isArray(input.working.edges) || !Array.isArray(input.working.modules)) return fail(res, 400, '状态无效');
      session.rounds[index].checkpoint = { at: new Date().toISOString(), clientAt: String(input.clientAt || ''), elapsedMs: Math.max(0, Math.min(600000, Number(input.elapsedMs) || 0)), working: input.working };
      session.rounds[index].startedAt ||= String(input.startedAt || '');
      save(session); return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/finish' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = findSession(input);
      if (!session) return fail(res, 404, '实验会话不存在');
      if (session.rounds.some(round => !round.completedAt)) return fail(res, 400, '请先完成三轮任务');
      session.comparison = {
        detectionRank: String(input.detectionRank || '').slice(0, 30),
        impactRank: String(input.impactRank || '').slice(0, 30),
        preference: String(input.preference || '').slice(0, 10),
        interview: String(input.interview || '').slice(0, 5000),
      };
      const manual = adminAllowed(req) && Array.isArray(input.manual) ? input.manual : [];
      for (let i = 0; i < 3; i++) {
        const item = manual[i] || {};
        session.rounds[i].manual = {
          F: [0, 1].includes(item.F) ? item.F : '',
          R: [0, 1].includes(item.R) ? item.R : '',
          M: [0, 1].includes(item.M) ? item.M : '',
          valid: ['是', '否'].includes(item.valid) ? item.valid : '',
          note: String(item.note || '').slice(0, 1000),
        };
      }
      session.status = 'questionnaire';
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/questionnaire' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = findSession(input);
      if (!session) return fail(res, 404, '实验会话不存在');
      if (session.rounds.some(round => !round.completedAt)) return fail(res, 400, '请先完成三轮任务');
      const answers = validateAnswers(questionnaire.questions, input.answers);
      if (session.questionnaire) {
        if (JSON.stringify(session.questionnaire.answers) !== JSON.stringify(answers)) return fail(res, 409, '问卷已提交，不能重复修改');
        writeResultFiles(session);
        return send(res, 200, { ok: true, alreadySaved: true });
      }
      session.questionnaire = { version: questionnaire.version, startedAt: String(input.startedAt || ''), submittedAt: new Date().toISOString(), answers };
      session.finishedAt = session.questionnaire.submittedAt;
      session.status = 'completed';
      save(session);
      writeResultFiles(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/exit' && req.method === 'POST') {
      const session = findSession(await bodyJson(req));
      if (!session) return fail(res, 404, '实验会话不存在');
      session.status = 'withdrawn'; session.finishedAt = new Date().toISOString(); save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/admin/score' && req.method === 'POST') {
      if (!adminAllowed(req)) return fail(res, 403, '仅本机主持人可判分');
      const input = await bodyJson(req), session = sessions.get(input.sessionId);
      if (!session || !Number.isInteger(input.round) || input.round < 0 || input.round > 2) return fail(res, 400, '会话或轮次无效');
      session.rounds[input.round].manual = { F: [0,1].includes(input.F) ? input.F : '', R: [0,1].includes(input.R) ? input.R : '', M: [0,1].includes(input.M) ? input.M : '', valid: ['是','否'].includes(input.valid) ? input.valid : '', note: String(input.note || '').slice(0,1000) };
      save(session); writeResultFiles(session); return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/admin/sessions' && req.method === 'GET') {
      if (!adminAllowed(req)) return fail(res, 403, '仅本机主持人可查看');
      return send(res, 200, allSessions().filter(s => !s.participant.startsWith('TEST')).map(s => ({ id:s.id, participant:s.participant, status:s.status, startedAt:s.startedAt, rounds:s.rounds.map((r,i) => ({ round:i, taskId:s.assignment[i]?.taskId, mode:s.assignment[i]?.mode, completedAt:r.completedAt||'', manual:r.manual||null })) })));
    }
    if (url.pathname === '/api/export.csv' && req.method === 'GET') {
      if (!adminAllowed(req)) return fail(res, 403, '仅可使用启动窗口的本机管理链接导出');
      const rows = allSessions().filter(session => !session.participant.startsWith('TEST')).flatMap(session => session.assignment.map((_, index) => metricsForRound(session, index)));
      return exportCsv(res, 'study-results.csv', CSV_COLUMNS, rows);
    }
    if (url.pathname === '/api/questionnaire.csv' && req.method === 'GET') {
      if (!adminAllowed(req)) return fail(res, 403, '仅本机可导出');
      const rows = allSessions().filter(s => !s.participant.startsWith('TEST')).map(questionnaireRow);
      return exportCsv(res, 'study-questionnaire.csv', QUESTIONNAIRE_COLUMNS, rows);
    }
    if (url.pathname === '/api/export.json' && req.method === 'GET') {
      if (!adminAllowed(req)) return fail(res, 403, '仅可使用启动窗口的本机管理链接导出');
      res.setHeader('Content-Disposition', 'attachment; filename="study-events.json"');
      return send(res, 200, allSessions().map(({ token, ...session }) => session));
    }
    return fail(res, 404, '接口不存在');
  } catch (error) {
    console.error(error);
    return fail(res, 500, error.message || '服务错误');
  }
});

server.listen(port, host, () => {
  console.log(`STUDY_URL=http://127.0.0.1:${port}/?code=${accessCode}&admin=${adminCode}`);
  console.log(`STUDY_RUN_ID=${runId}`);
  if (host === '0.0.0.0') {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const address of entries || []) if (address.family === 'IPv4' && !address.internal) console.log(`STUDY_LAN_URL=http://${address.address}:${port}/?code=${accessCode}`);
    }
  }
});
if (launcherPid) setInterval(() => { try { process.kill(launcherPid, 0); } catch { server.close(); } }, 1500).unref();
