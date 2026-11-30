import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ASSIGNMENTS, getAssignment } from './assignments.js';
import { CSV_COLUMNS, csvCell, metricsForRound } from './metrics.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const dataDir = process.env.STUDY_DATA_DIR || path.join(root, 'data');
const materialsFile = path.join(root, 'materials.json');
const host = process.env.STUDY_HOST || '127.0.0.1';
const port = Number(process.env.STUDY_PORT || 4273);
const accessCode = process.env.STUDY_ACCESS_CODE || crypto.randomBytes(12).toString('hex');
const adminCode = process.env.STUDY_ADMIN_CODE || crypto.randomBytes(16).toString('hex');
const launcherPid = Number(process.env.STUDY_LAUNCHER_PID || 0);
const runId = process.env.STUDY_RUN_ID || crypto.randomUUID();
const sessions = new Map();
fs.mkdirSync(dataDir, { recursive: true });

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
  const target = path.join(dataDir, `${session.id}.json`);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(session, null, 2), 'utf8');
  fs.renameSync(temp, target);
}
function allSessions() {
  const results = [];
  for (const name of fs.readdirSync(dataDir)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    try { results.push(JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'))); } catch { /* keep other sessions exportable */ }
  }
  return results.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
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
      return send(res, 200, { version: materials.version, participants: Object.keys(ASSIGNMENTS), assignments: ASSIGNMENTS });
    }
    if (url.pathname === '/api/start' && req.method === 'POST') {
      const input = await bodyJson(req);
      const participant = String(input.participant || '').trim().toUpperCase();
      const assignment = getAssignment(participant);
      if (!assignment) return fail(res, 400, '请选择 P01–P09；测试请使用 TEST');
      const materials = loadMaterials();
      const id = crypto.randomUUID();
      const session = { id, participant, assignment, materials, startedAt: new Date().toISOString(), events: [], rounds: [{}, {}, {}], comparison: null, finishedAt: null };
      sessions.set(id, session);
      save(session);
      return send(res, 200, { sessionId: id, assignment, materials: publicMaterials(materials) });
    }
    if (url.pathname === '/api/event' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = sessions.get(input.sessionId);
      if (!session) return fail(res, 404, '实验会话不存在；请重新开始');
      const event = input.event;
      if (!event || !Number.isInteger(event.round) || event.round < 0 || event.round > 2 || !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0 || event.elapsedMs > 600000 || !/^[a-z_]{2,32}$/.test(event.type) || session.events.length >= 2000) return fail(res, 400, '事件格式无效');
      session.events.push({ at: new Date().toISOString(), round: event.round, elapsedMs: Math.round(event.elapsedMs), type: event.type, target: String(event.target || '').slice(0, 80), value: String(event.value || '').slice(0, 2000) });
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/round' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = sessions.get(input.sessionId);
      if (!session) return fail(res, 404, '实验会话不存在');
      const index = Number(input.index);
      if (!Number.isInteger(index) || index < 0 || index > 2 || !Array.isArray(input.steps) || input.steps.length > 20 || !Array.isArray(input.edges) || input.edges.length > 40) return fail(res, 400, '轮次数据无效');
      session.rounds[index] = { ...session.rounds[index], durationMs: Math.max(0, Math.min(600000, Math.round(Number(input.durationMs) || 0))), steps: input.steps.map(step => ({ id: String(step.id || '').slice(0, 80), title: String(step.title || '').slice(0, 200), detail: String(step.detail || '').slice(0, 2000) })), edges: input.edges.map(edge => ({ from: String(edge.from || '').slice(0, 80), to: String(edge.to || '').slice(0, 80), fromSide: edge.fromSide === 'left' ? 'left' : 'right', toSide: edge.toSide === 'right' ? 'right' : 'left' })), modules: Array.isArray(input.modules) ? input.modules.map(module => ({ id: String(module.id || '').slice(0, 80), title: String(module.title || '').slice(0, 200), stepIds: Array.isArray(module.stepIds) ? module.stepIds.map(id => String(id).slice(0, 80)) : [] })) : [], moduleEdges: Array.isArray(input.moduleEdges) ? input.moduleEdges : [], completedAt: new Date().toISOString() };
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/finish' && req.method === 'POST') {
      const input = await bodyJson(req);
      const session = sessions.get(input.sessionId);
      if (!session) return fail(res, 404, '实验会话不存在');
      session.comparison = {
        detectionRank: String(input.detectionRank || '').slice(0, 30),
        impactRank: String(input.impactRank || '').slice(0, 30),
        preference: String(input.preference || '').slice(0, 10),
        interview: String(input.interview || '').slice(0, 5000),
      };
      const manual = Array.isArray(input.manual) ? input.manual : [];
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
      session.finishedAt = new Date().toISOString();
      save(session);
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/export.csv' && req.method === 'GET') {
      if (!local(req) || req.headers['x-study-admin'] !== adminCode) return fail(res, 403, '仅可使用启动窗口的本机管理链接导出');
      const rows = allSessions().filter(session => !session.participant.startsWith('TEST')).flatMap(session => session.assignment.map((_, index) => metricsForRound(session, index)));
      const csv = '\uFEFF' + [CSV_COLUMNS.join(','), ...rows.map(row => CSV_COLUMNS.map(column => csvCell(row[column])).join(','))].join('\r\n');
      res.setHeader('Content-Disposition', 'attachment; filename="study-results.csv"');
      return send(res, 200, csv, 'text/csv; charset=utf-8');
    }
    if (url.pathname === '/api/export.json' && req.method === 'GET') {
      if (!local(req) || req.headers['x-study-admin'] !== adminCode) return fail(res, 403, '仅可使用启动窗口的本机管理链接导出');
      res.setHeader('Content-Disposition', 'attachment; filename="study-events.json"');
      return send(res, 200, allSessions());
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
