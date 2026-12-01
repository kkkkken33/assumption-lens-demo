const $ = id => document.getElementById(id);
const code = new URLSearchParams(location.search).get('code') || '';
const adminCode = new URLSearchParams(location.search).get('admin') || '';
const modeNames = { A: '文字计划', B: '普通任务图', C: 'Assumption Lens' };
const stages = ['setup', 'ready', 'experiment', 'comparison', 'questionnaire', 'done'];
const state = { sessionId: '', token: '', participant: '', assignment: [], configAssignments: {}, materials: null, questionnaire: null, round: -1, task: null, working: null, roundStartedAt: '', surveyStartedAt: '', selectedStep: '', selectedModule: '', roundStart: 0, timer: null, ending: false, eventQueue: Promise.resolve(), firstInputs: new Set(), wire: null };
const clone = value => JSON.parse(JSON.stringify(value));
const uid = () => globalThis.crypto?.randomUUID?.() || 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, letter => { const n = Math.floor(Math.random() * 16); return (letter === 'x' ? n : (n & 3) | 8).toString(16); });

function show(stage) { for (const name of stages) $(name).classList.toggle('hidden', name !== stage); window.scrollTo(0, 0); }
function toast(message) { const el = $('toast'); el.textContent = message; el.classList.remove('hidden'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.add('hidden'), 3500); }
function warnStructure(target, message) {
  log('warning_shown', target, message);
  $('warningText').textContent = message;
  $('criticalWarning').classList.remove('hidden');
  return new Promise(resolve => {
    const close = proceed => {
      $('criticalWarning').classList.add('hidden');
      $('warningCancel').removeEventListener('click', cancel);
      $('warningProceed').removeEventListener('click', confirm);
      log(proceed ? 'warning_proceed' : 'warning_cancelled', target);
      resolve(proceed);
    };
    const cancel = () => close(false), confirm = () => close(true);
    $('warningCancel').addEventListener('click', cancel);
    $('warningProceed').addEventListener('click', confirm);
  });
}
async function api(route, options = {}) {
  const response = await fetch(`/api/${route}`, { ...options, headers: { 'Content-Type': 'application/json', 'X-Study-Code': code, ...(options.headers || {}) } });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!response.ok) { const error = new Error(data.error || `请求失败：${response.status}`); error.status = response.status; throw error; }
  return data;
}
function post(route, data) { return api(route, { method: 'POST', body: JSON.stringify({ ...data, token: state.token }) }); }
function elapsed() { return Math.max(0, Math.round(performance.now() - state.roundStart)); }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function durablePost(route, data) {
  for (let attempt = 0; ; attempt++) {
    try { const result = await post(route, data); $('saveStatus').textContent = '操作已保存到主机'; return result; }
    catch (error) { if (error.status >= 400 && error.status < 500) throw error; $('saveStatus').textContent = '网络中断，正在重试保存'; if (attempt >= 20) throw error; await wait(Math.min(1000 * 2 ** attempt, 8000)); }
  }
}
let checkpointTimer;
function checkpoint() {
  if (!state.working || state.round < 0 || state.ending) return;
  const local = { clientAt: new Date().toISOString(), elapsedMs: elapsed(), working: clone(state.working) };
  localStorage.setItem(`studyWorking-${state.sessionId}-${state.round}`, JSON.stringify(local));
  clearTimeout(checkpointTimer);
  checkpointTimer = setTimeout(() => {
    const payload = { sessionId: state.sessionId, index: state.round, startedAt: state.roundStartedAt, clientAt: new Date().toISOString(), elapsedMs: elapsed(), working: clone(state.working) };
    state.eventQueue = state.eventQueue.then(() => durablePost('checkpoint', payload)).catch(error => { $('saveStatus').textContent = `保存失败：${error.message}`; });
  }, 400);
}
function log(type, target = '', value = '', before = null, after = null) {
  if (state.round < 0 || state.ending) return;
  const source = ['round_start','page_hidden','page_visible','network_restored','session_resumed','warning_shown'].includes(type) || (type === 'round_submit' && value === 'timeout') ? 'system' : 'user';
  const event = { id: uid(), clientAt: new Date().toISOString(), round: state.round, elapsedMs: elapsed(), type, target, value: String(value).slice(0, 2000), before, after, source };
  const key = `studyEvents-${state.sessionId}`;
  const pending = JSON.parse(localStorage.getItem(key) || '[]'); pending.push(event); localStorage.setItem(key, JSON.stringify(pending));
  flushEvents();
  if (!['step_open', 'module_open', 'impact_view', 'warning_shown', 'round_start'].includes(type)) checkpoint();
}
function flushEvents() {
  const sessionId = state.sessionId, key = `studyEvents-${sessionId}`;
  state.eventQueue = state.eventQueue.then(async () => {
    for (;;) {
      const pending = JSON.parse(localStorage.getItem(key) || '[]');
      if (!pending.length) break;
      await durablePost('event', { sessionId, event: pending[0] });
      pending.shift(); localStorage.setItem(key, JSON.stringify(pending));
    }
  }).catch(error => { $('saveStatus').textContent = `网络中断，待上传事件保留在此浏览器：${error.message}`; });
}
function markEditStart(stepId) {
  if (state.firstInputs.has(stepId)) return;
  state.firstInputs.add(stepId);
  log('step_edit_start', stepId);
}
function assignmentText(assignment) { return assignment.map(({ mode, taskId }, index) => `${index + 1} · ${mode} ${modeNames[mode]} / 任务 ${taskId}`).join('　→　'); }
function populateComparisonChoices() {
  const ordinal = ['第一个任务', '第二个任务', '第三个任务'];
  const label = mode => {
    const index = state.assignment.findIndex(item => item.mode === mode);
    const taskId = state.assignment[index]?.taskId;
    const title = state.materials.tasks.find(item => item.id === taskId)?.title || '';
    return `${mode} ${modeNames[mode]}｜${ordinal[index]}（任务 ${taskId}：${title}）`;
  };
  $('comparisonAssignment').textContent = state.assignment.map(({ mode }) => label(mode)).join('　／　');
  for (const select of [$('detectionRank'), $('impactRank')]) {
    const previous = select.value;
    select.replaceChildren(new Option('请选择完整排序', ''));
    for (const order of ['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA']) select.append(new Option(order.split('').map(label).join(' ＞ '), order));
    select.append(new Option('无法判断', '?'));
    select.value = previous;
  }
  for (const option of $('preference').options) if (modeNames[option.value]) option.textContent = label(option.value);
}

async function init() {
  if (!adminCode) document.querySelector('.exports').classList.add('hidden');
  if (!adminCode) { document.querySelector('.host-only').classList.add('hidden'); document.querySelector('.host-admin').classList.add('hidden'); }
  try {
    const config = await api('config');
    state.configAssignments = config.assignments;
    $('participant').append(...config.participants.map(participant => {
      const option = document.createElement('option'); option.value = participant; option.textContent = participant; return option;
    }));
    $('assignmentPreview').textContent = `模板版本 ${config.version}。请选择参与者编号。`;
  } catch (error) { $('assignmentPreview').textContent = error.message; toast(error.message); }
  $('participant').addEventListener('change', updatePreview);
  $('practice').addEventListener('change', updatePreview);
  $('start').addEventListener('click', prepare);
  $('backSetup').addEventListener('click', () => show('setup'));
  $('begin').addEventListener('click', () => beginRound(0));
  $('nextRound').addEventListener('click', advanceRound);
  $('finish').addEventListener('click', finish);
  $('submitQuestionnaire').addEventListener('click', submitQuestionnaire);
  $('exitStudy').addEventListener('click', exitStudy);
  $('exitComparison').addEventListener('click', exitStudy);
  $('exitQuestionnaire').addEventListener('click', exitStudy);
  $('newParticipant').addEventListener('click', () => location.reload());
  $('exportCsv').addEventListener('click', () => download('export.csv', 'study-results.csv'));
  $('exportSurvey').addEventListener('click', () => download('questionnaire.csv', 'study-questionnaire.csv'));
  $('exportJson').addEventListener('click', () => download('export.json', 'study-events.json'));
  if (adminCode) { $('scoreSession').addEventListener('change', renderHostScore); $('saveHostScore').addEventListener('click', saveHostScore); $('refreshHostSessions').addEventListener('click', loadHostSessions); loadHostSessions(); }
  document.addEventListener('pointerup', event => {
    if (!state.wire) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.port');
    if (target && target.dataset.node !== state.wire.node) completeWire(target);
  });
  document.addEventListener('visibilitychange', () => { if (state.round >= 0 && !state.ending) log(document.hidden ? 'page_hidden' : 'page_visible'); });
  window.addEventListener('online', () => { if (state.round >= 0) log('network_restored'); });
  const stored = JSON.parse(localStorage.getItem('studyResume') || 'null');
  if (stored?.sessionId && stored?.token && confirm('发现上次未完成的实验，是否恢复？')) {
    state.token = stored.token;
    try { const resumed = await post('resume', { sessionId: stored.sessionId }); restoreSession(resumed); flushEvents(); }
    catch { localStorage.removeItem('studyResume'); }
  }
}
let hostSessions = [];
async function loadHostSessions() {
  try {
    hostSessions = await api('admin/sessions', { headers: { 'X-Study-Admin': adminCode } });
    const select = $('scoreSession'); select.replaceChildren(new Option('选择参与者与轮次', ''));
    for (const session of hostSessions) for (const round of session.rounds) if (round.completedAt) select.append(new Option(`${session.participant} · 第${round.round + 1}轮 ${round.mode} / 任务${round.taskId}`, `${session.id}:${round.round}`));
  } catch { /* admin controls are local only */ }
}
function renderHostScore() {
  const value = $('scoreSession').value, target = $('hostScoreRows'); target.replaceChildren(); if (!value) return;
  const [id, index] = value.split(':'), saved = hostSessions.find(s => s.id === id)?.rounds[Number(index)]?.manual || {};
  for (const field of ['F','R','M']) { const label = make('label', '', field); const select = make('select'); select.dataset.score = field; select.append(new Option('待判', ''), new Option('0 否', '0'), new Option('1 是', '1')); select.value = String(saved[field] ?? ''); label.append(select); target.append(label); }
  const valid = make('select'); valid.dataset.score = 'valid'; valid.append(new Option('待判', ''), new Option('有效', '是'), new Option('无效', '否')); valid.value = saved.valid || ''; target.append(valid);
  const note = make('input', 'edit-field'); note.dataset.score = 'note'; note.placeholder = '判分依据或异常'; note.value = saved.note || ''; target.append(note);
}
async function saveHostScore() {
  const value = $('scoreSession').value; if (!value) return;
  const [sessionId, index] = value.split(':'), get = field => document.querySelector(`[data-score="${field}"]`).value;
  try { await api('admin/score', { method:'POST', headers:{'X-Study-Admin':adminCode}, body:JSON.stringify({ sessionId, round:Number(index), F:get('F') === '' ? '' : Number(get('F')), R:get('R') === '' ? '' : Number(get('R')), M:get('M') === '' ? '' : Number(get('M')), valid:get('valid'), note:get('note') }) }); toast('判分已保存'); loadHostSessions(); }
  catch (error) { toast(error.message); }
}
function updatePreview() {
  const participant = $('practice').checked ? 'TEST' : $('participant').value;
  $('participant').disabled = $('practice').checked;
  const assignment = state.configAssignments[participant === 'TEST' ? 'P01' : participant];
  $('start').disabled = !assignment;
  $('assignmentPreview').textContent = assignment ? assignment.map(([mode, task], i) => `${i + 1} · ${mode} ${modeNames[mode]} / 任务 ${task}`).join('　→　') : '选择编号后显示三轮安排';
}
async function prepare() {
  const participant = $('practice').checked ? 'TEST' : $('participant').value;
  try {
    $('start').disabled = true;
    const result = await post('start', { participant, consent: $('consent').checked });
    Object.assign(state, { sessionId: result.sessionId, token: result.token, participant, assignment: result.assignment, materials: result.materials, questionnaire: result.questionnaire });
    populateComparisonChoices();
    localStorage.setItem('studyResume', JSON.stringify({ sessionId: result.sessionId, token: result.token }));
    $('readyTitle').textContent = `${participant} · 三轮实验`;
    $('readySequence').replaceChildren(...result.assignment.map(({ mode, taskId }, i) => {
      const div = document.createElement('div'); const small = document.createElement('small'); small.textContent = `ROUND 0${i + 1}`;
      const strong = document.createElement('strong'); strong.textContent = `${mode} ${modeNames[mode]} · 任务 ${taskId}`;
      div.append(small, strong); return div;
    }));
    show('ready');
  } catch (error) { toast(error.message); } finally { $('start').disabled = false; }
}
function createWorking(task) {
  return {
    steps: clone(task.steps), modules: clone(task.modules),
    edges: task.edges.map(([from, to], i) => ({ id: `e${i}`, from, to, fromSide: 'right', toSide: 'left' })),
    moduleEdges: task.modules.slice(1).map((module, i) => ({ id: `me${i}`, from: task.modules[i].id, to: module.id, fromSide: 'right', toSide: 'left' })),
    positions: {}, resolved: false,
  };
}
function beginRound(index) {
  state.round = index; state.ending = false; state.firstInputs.clear(); state.wire = null;
  const { mode, taskId } = state.assignment[index];
  state.task = state.materials.tasks.find(task => task.id === taskId);
  state.working = createWorking(state.task);
  state.roundStartedAt = new Date().toISOString();
  state.selectedStep = ''; state.selectedModule = '';
  $('roundHeading').textContent = `第 ${index + 1} 轮 · ${modeNames[mode]}`;
  $('methodTag').textContent = `方法 ${mode} / 任务 ${taskId}`;
  $('methodTitle').textContent = modeNames[mode];
  $('taskTitle').textContent = state.task.title;
  $('taskRequirement').textContent = state.task.requirement;
  $('progress').replaceChildren(...[0, 1, 2].map(i => { const span = document.createElement('span'); span.className = i === index ? 'active' : i < index ? 'done' : ''; return span; }));
  $('nextRound').innerHTML = index === 2 ? '进入比较访谈 <span>→</span>' : '结束本轮并继续 <span>→</span>';
  $('saveStatus').textContent = '操作会自动保存';
  renderMethod(); show('experiment');
  state.roundStart = performance.now();
  log('round_start', taskId);
  checkpoint();
  clearInterval(state.timer); state.timer = setInterval(tick, 200); tick();
}
function tick() {
  const remaining = Math.max(0, 130000 - elapsed());
  const seconds = Math.ceil(remaining / 1000);
  $('timer').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  $('timer').parentElement.classList.toggle('urgent', remaining <= 30000);
  if (remaining === 0 && $('criticalWarning').classList.contains('hidden')) advanceRound('timeout');
}
async function advanceRound(reason = 'manual') {
  if (state.ending) return;
  log('round_submit', state.task?.id || '', typeof reason === 'string' ? reason : 'manual');
  document.activeElement?.blur?.();
  state.ending = true; clearInterval(state.timer); $('nextRound').disabled = true;
  try {
    clearTimeout(checkpointTimer); await state.eventQueue;
    const w = state.working;
    await durablePost('round', { sessionId: state.sessionId, index: state.round, startedAt: state.roundStartedAt, durationMs: elapsed(), steps: w.steps, modules: w.modules, edges: w.edges, moduleEdges: w.moduleEdges });
    localStorage.removeItem(`studyWorking-${state.sessionId}-${state.round}`);
    if (state.round < 2) beginRound(state.round + 1);
    else { renderScoring(); show('comparison'); }
  } catch (error) { state.ending = false; toast(error.message); }
  finally { $('nextRound').disabled = false; }
}
function renderMethod() {
  const mode = state.assignment[state.round].mode;
  const area = $('methodArea'); area.replaceChildren();
  $('inspectorBody').replaceChildren();
  if (mode === 'A') renderText(area);
  if (mode === 'B') renderTaskGraph(area);
  if (mode === 'C') renderLens(area);
}
function make(tag, className = '', text = '') { const element = document.createElement(tag); if (className) element.className = className; if (text) element.textContent = text; return element; }
function renderText(area) {
  const list = make('div', 'step-list');
  state.working.steps.forEach((step, i) => {
    const card = make('div', 'step-card'); const top = make('div', 'step-top');
    top.append(make('span', 'step-num', String(i + 1).padStart(2, '0')), make('strong', '', step.title));
    const module = state.working.modules.find(item => item.stepIds.includes(step.id));
    top.append(make('small', '', module?.title || '新增步骤'));
    const textarea = make('textarea', 'step-textarea'); textarea.value = step.detail; textarea.setAttribute('aria-label', `编辑${step.title}`);
    textarea.addEventListener('focus', () => log('step_open', step.id));
    const original = step.detail;
    textarea.addEventListener('input', () => { markEditStart(step.id); step.detail = textarea.value; checkpoint(); });
    textarea.addEventListener('change', () => log('step_edit', step.id, step.detail, original, step.detail));
    card.append(top, textarea); list.append(card);
  });
  area.append(list);
  $('inspectorBody').append(make('div', 'empty-inspector', '文字计划按步骤排列。点击左侧文本即可直接修改，系统会记录首次修改时间及最终内容。'));
}
function graphToolbar(parent, kind) {
  const bar = make('div', 'graph-toolbar');
  const add = make('button', 'button subtle', kind === 'module' ? '＋ 添加模块' : '＋ 添加步骤');
  add.type = 'button'; add.addEventListener('click', () => kind === 'module' ? addModule() : addStep());
  bar.append(add, make('span', 'graph-tip', '拖动方框调整位置 · 从圆点连线 · 点击线删除'));
  parent.append(bar);
}
function renderTaskGraph(area) {
  graphToolbar(area, 'step');
  const scroll = make('div', 'graph-scroll'); area.append(scroll);
  renderGraph(scroll, 'steps', state.working.steps, state.working.edges, { width: 970, onOpen: step => openStep(step.id) });
  showEmptyInspector();
}
function renderLens(area) {
  area.append(make('p', 'module-caption', '先查看模块关系，再点击模块展开里面的步骤。黄色模块含待审核的实现决策。'));
  graphToolbar(area, 'module');
  const scroll = make('div', 'graph-scroll'); area.append(scroll);
  renderGraph(scroll, 'modules', state.working.modules, state.working.moduleEdges, { width: 550, onOpen: module => openModule(module.id) });
  showEmptyInspector();
}
function showEmptyInspector() {
  const div = make('div', 'empty-inspector'); div.append(make('span', '', '⌕'), make('strong', '', '选择计划中的一步'), make('p', '', '点击图节点查看和修改内容。Assumption Lens 可先打开模块，再查看内部步骤。'));
  $('inspectorBody').replaceChildren(div);
}
function ensurePositions(key, items, width) {
  const positions = state.working.positions[key] ||= {};
  items.forEach((item, i) => { if (!positions[item.id]) positions[item.id] = { x: 22 + i * (key.startsWith('child') ? 205 : key === 'modules' ? 252 : 225), y: key.startsWith('child') ? 57 : 100 }; });
  return positions;
}
function renderGraph(parent, key, items, edges, options) {
  parent.replaceChildren();
  const board = make('div', 'graph-board');
  const spacing = key.startsWith('child') ? 205 : key === 'modules' ? 252 : 225;
  const nodeWidth = key.startsWith('child') ? 165 : 185;
  const neededWidth = 22 + Math.max(0, items.length - 1) * spacing + nodeWidth + 26;
  board.style.width = `${Math.max(options.width, neededWidth, parent.clientWidth || 0)}px`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); board.append(svg);
  const positions = ensurePositions(key, items, options.width);
  const nodeElements = new Map();
  for (const [index, item] of items.entries()) {
    const node = make('div', 'graph-node'); node.dataset.id = item.id; node.tabIndex = 0; node.setAttribute('role', 'button'); node.setAttribute('aria-label', `${item.title}，查看细节`);
    node.style.left = `${positions[item.id].x}px`; node.style.top = `${positions[item.id].y}px`;
    if (key === 'modules' && !state.working.resolved && item.stepIds.includes(state.task.options[0]?.applyStepId)) node.classList.add('pending');
    node.append(make('small', '', key === 'modules' ? `MODULE ${String(index + 1).padStart(2, '0')}` : `STEP ${String(index + 1).padStart(2, '0')}`), make('strong', '', item.title), make('p', '', key === 'modules' ? `${item.stepIds.length} 个步骤 · 点击展开` : item.detail));
    for (const side of ['left', 'right']) {
      const port = make('button', `port ${side}`); port.type = 'button'; port.dataset.node = item.id; port.dataset.side = side; port.dataset.graph = key; port.setAttribute('aria-label', `${item.title}${side === 'left' ? '左' : '右'}连接点`);
      port.addEventListener('pointerdown', event => { event.stopPropagation(); event.preventDefault(); if (state.wire && state.wire.node !== item.id) completeWire(port); else { state.wire = { graph: key, node: item.id, side }; port.classList.add('chosen'); toast('请点击或拖到另一个方框的连接点'); } });
      node.append(port);
    }
    node.addEventListener('click', event => { if (!event.target.closest('.port') && node.dataset.justMoved !== 'yes') options.onOpen(item); });
    node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); options.onOpen(item); } });
    enableDrag(node, item.id, key, positions, () => redraw());
    board.append(node); nodeElements.set(item.id, node);
  }
  parent.append(board);
  function redraw() {
    svg.replaceChildren();
    for (const [edgeIndex, edge] of edges.entries()) {
      const from = nodeElements.get(edge.from), to = nodeElements.get(edge.to);
      if (!from || !to) continue;
      const a = positions[edge.from], b = positions[edge.to];
      const sx = a.x + (edge.fromSide === 'left' ? 0 : from.offsetWidth), sy = a.y + from.offsetHeight / 2;
      const tx = b.x + (edge.toSide === 'right' ? to.offsetWidth : 0), ty = b.y + to.offsetHeight / 2;
      const directionA = edge.fromSide === 'left' ? -1 : 1, directionB = edge.toSide === 'right' ? 1 : -1;
      const bend = Math.max(35, Math.abs(tx - sx) * .35);
      const routeAround = sx >= tx || edge.fromSide === edge.toSide;
      const upperLane = Math.min(a.y, b.y) - 52 - edgeIndex * 9;
      const lane = upperLane >= 12 ? upperLane : Math.max(a.y + from.offsetHeight, b.y + to.offsetHeight) + 35 + edgeIndex * 9;
      const startExit = sx + directionA * 30, endEntry = tx + directionB * 30;
      const pathText = routeAround
        ? `M ${sx} ${sy} L ${startExit} ${sy} L ${startExit} ${lane} L ${endEntry} ${lane} L ${endEntry} ${ty} L ${tx} ${ty}`
        : `M ${sx} ${sy} C ${sx + directionA * bend} ${sy}, ${tx + directionB * bend} ${ty}, ${tx} ${ty}`;
      const visible = document.createElementNS('http://www.w3.org/2000/svg', 'path'); visible.setAttribute('d', pathText); visible.setAttribute('class', 'edge-visible'); svg.append(visible);
      const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path'); hit.setAttribute('d', pathText); hit.setAttribute('class', 'edge-hit'); hit.addEventListener('click', async () => { if (state.assignment[state.round].mode === 'C' && !(await warnStructure(edge.id, '删除这条连接可能改变模块或步骤的先后关系，并影响后续执行。请对照需求确认。'))) return; const index = edges.findIndex(item => item.id === edge.id); if (index >= 0) { edges.splice(index, 1); log('edge_delete', edge.id, `${edge.from}→${edge.to}`, edge, null); redraw(); } }); svg.append(hit);
    }
  }
  requestAnimationFrame(redraw);
}
function enableDrag(node, id, graph, positions, redraw) {
  node.addEventListener('pointerdown', event => {
    if (event.target.closest('.port')) return;
    const originX = event.clientX, originY = event.clientY, start = { ...positions[id] }; let moved = false;
    node.setPointerCapture(event.pointerId);
    const move = update => { const dx = update.clientX - originX, dy = update.clientY - originY; if (Math.abs(dx) + Math.abs(dy) > 4) moved = true; if (!moved) return; const board = node.parentElement; positions[id] = { x: Math.max(5, Math.min(board.clientWidth - node.offsetWidth - 5, start.x + dx)), y: Math.max(5, Math.min(board.clientHeight - node.offsetHeight - 5, start.y + dy)) }; node.style.left = `${positions[id].x}px`; node.style.top = `${positions[id].y}px`; redraw(); };
    const up = () => { node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); if (moved) { node.dataset.justMoved = 'yes'; setTimeout(() => { node.dataset.justMoved = ''; }, 100); log('node_move', id, `${graph}:${Math.round(positions[id].x)},${Math.round(positions[id].y)}`, start, positions[id]); } };
    node.addEventListener('pointermove', move); node.addEventListener('pointerup', up);
  });
}
function completeWire(port) {
  const wire = state.wire; if (!wire || wire.graph !== port.dataset.graph || wire.node === port.dataset.node) return;
  const edges = wire.graph === 'modules' ? state.working.moduleEdges : state.working.edges;
  if (!edges.some(edge => edge.from === wire.node && edge.to === port.dataset.node)) {
    const edge = { id: `user-${uid()}`, from: wire.node, to: port.dataset.node, fromSide: wire.side, toSide: port.dataset.side };
    edges.push(edge); log('edge_add', edge.id, `${edge.from}:${edge.fromSide}→${edge.to}:${edge.toSide}`, null, edge);
  }
  state.wire = null;
  renderMethod();
  if (state.assignment[state.round].mode === 'C' && state.selectedModule) renderLensInspector();
  toast('连接已更新');
}
function openStep(id) { state.selectedStep = id; log('step_open', id); renderStepEditor(); }
function renderStepEditor() {
  const step = state.working.steps.find(item => item.id === state.selectedStep); if (!step) return;
  const target = $('inspectorBody');
  if (state.assignment[state.round].mode === 'B') target.replaceChildren();
  else { const old = target.querySelector('.step-editor'); old?.remove(); }
  const section = make('div', 'step-editor'); section.append(make('h3', '', step.title));
  const titleLabel = make('label', '', '步骤名称'); const title = make('input', 'edit-field'); title.value = step.title; titleLabel.append(title);
  const detailLabel = make('label', '', '具体行为'); const detail = make('textarea', 'edit-field'); detail.rows = 4; detail.value = step.detail; detailLabel.append(detail);
  detail.addEventListener('input', () => markEditStart(step.id)); title.addEventListener('input', () => markEditStart(step.id));
  const actions = make('div', 'inspector-actions'); const save = make('button', 'button primary', '保存修改'); const remove = make('button', 'button danger', '删除步骤');
  save.addEventListener('click', () => { const before = { ...step }; step.title = title.value.trim() || step.title; step.detail = detail.value; log('step_edit', step.id, step.detail, before, { ...step }); renderMethod(); if (state.assignment[state.round].mode === 'C') { state.selectedModule ||= state.working.modules.find(m => m.stepIds.includes(step.id))?.id; renderLensInspector(); } else renderStepEditor(); });
  remove.addEventListener('click', async () => { if (state.assignment[state.round].mode === 'C' && !(await warnStructure(step.id, '删除步骤也会删除与它相连的关系，后续行为可能因此变化。你可以继续删除。'))) return; const before = { ...step }; state.working.steps = state.working.steps.filter(item => item.id !== step.id); state.working.edges = state.working.edges.filter(edge => edge.from !== step.id && edge.to !== step.id); state.working.modules.forEach(module => { module.stepIds = module.stepIds.filter(item => item !== step.id); }); log('step_delete', step.id, '', before, null); state.selectedStep = ''; renderMethod(); if (state.assignment[state.round].mode === 'C' && state.selectedModule) renderLensInspector(); });
  actions.append(save, remove); section.append(titleLabel, detailLabel, actions); target.append(section);
}
function addStep() {
  const id = `new-${uid()}`; const step = { id, title: '新步骤', detail: '点击此节点填写具体行为。' };
  state.working.steps.push(step); if (state.selectedModule) state.working.modules.find(m => m.id === state.selectedModule)?.stepIds.push(id);
  log('step_add', id, '', null, step); renderMethod(); if (state.assignment[state.round].mode === 'C' && state.selectedModule) renderLensInspector(); else openStep(id);
}
function addModule() {
  const id = `newm-${uid()}`; state.working.modules.push({ id, title: '新模块', stepIds: [] }); log('module_add', id); renderMethod(); openModule(id);
}
function openModule(id) { state.selectedModule = id; state.selectedStep = ''; log('module_open', id); renderLensInspector(); }
function renderLensInspector() {
  const module = state.working.modules.find(item => item.id === state.selectedModule); if (!module) return showEmptyInspector();
  const target = $('inspectorBody'); target.replaceChildren();
  target.append(make('h3', '', module.title), make('p', '', '点击步骤查看详细行为；从边框圆点可调整步骤连线。'));
  const titleLabel = make('label', '', '模块名称'); const title = make('input', 'edit-field'); title.value = module.title; titleLabel.append(title);
  title.addEventListener('change', () => { module.title = title.value.trim() || module.title; log('module_edit', module.id, module.title); renderMethod(); renderLensInspector(); });
  target.append(titleLabel);
  const actions = make('div', 'inspector-actions'); const add = make('button', 'button subtle', '＋ 添加步骤'); const remove = make('button', 'button danger', '删除模块');
  add.addEventListener('click', addStep); remove.addEventListener('click', async () => { if (!(await warnStructure(module.id, '删除模块会移除它的结构位置与连线，模块下的步骤将留在计划中但不再归属此模块。请检查后续顺序。'))) return; state.working.modules = state.working.modules.filter(item => item.id !== module.id); state.working.moduleEdges = state.working.moduleEdges.filter(edge => edge.from !== module.id && edge.to !== module.id); log('module_delete', module.id); state.selectedModule = ''; renderMethod(); }); actions.append(add, remove); target.append(actions);
  const steps = state.working.steps.filter(step => module.stepIds.includes(step.id));
  target.append(make('h4', '', '内部步骤图'));
  const child = make('div', 'child-graph graph-scroll'); target.append(child);
  renderGraph(child, `child-${module.id}`, steps, state.working.edges, { width: 430, onOpen: step => openStep(step.id) });
  if (module.stepIds.includes(state.task.options[0]?.applyStepId)) {
    target.append(make('h4', '', '实现决策 · 预设影响'));
    for (const option of state.task.options) {
      const card = make('div', 'lens-option'); card.append(make('strong', '', option.title));
      const preview = make('button', 'button subtle', '预览影响'); const impact = make('div', 'impact hidden', option.impact); preview.addEventListener('click', () => { impact.classList.toggle('hidden'); log('impact_view', option.id); });
      const apply = make('button', 'button primary', '采用此方案'); apply.addEventListener('click', () => { const step = state.working.steps.find(item => item.id === option.applyStepId); if (step) { const before = step.detail; step.detail = option.applyDetail; state.working.resolved = true; log('option_apply', step.id, option.id, before, step.detail); renderMethod(); renderLensInspector(); toast('方案已写入当前计划'); } });
      card.append(preview, apply, impact); target.append(card);
    }
  }
  if (state.selectedStep) renderStepEditor();
}
function renderScoring() {
  const container = $('manualRows'); container.replaceChildren();
  const header = make('div', 'score-row header'); ['轮次 / 任务', 'F 发现', 'R 修正', 'M 误改', '有效', '判分依据或异常'].forEach(text => header.append(make('span', '', text))); container.append(header);
  state.assignment.forEach(({ mode, taskId }, i) => {
    const row = make('div', 'score-row'); row.dataset.round = String(i); row.append(make('label', '', `第 ${i + 1} 轮 · ${mode} / 任务 ${taskId}`));
    for (const field of ['F', 'R', 'M']) { const select = make('select'); select.dataset.field = field; select.append(new Option('待判', ''), new Option('0 否', '0'), new Option('1 是', '1')); row.append(select); }
    const valid = make('select'); valid.dataset.field = 'valid'; valid.append(new Option('有效', '是'), new Option('无效', '否')); row.append(valid);
    const note = make('input'); note.dataset.field = 'note'; note.placeholder = '例：01:04 指出冲突'; row.append(note); container.append(row);
  });
}
async function finish() {
  try {
    $('finish').disabled = true;
    await state.eventQueue;
    const manual = [...document.querySelectorAll('#manualRows .score-row[data-round]')].map(row => {
      const get = key => row.querySelector(`[data-field="${key}"]`).value;
      return { F: get('F') === '' ? '' : Number(get('F')), R: get('R') === '' ? '' : Number(get('R')), M: get('M') === '' ? '' : Number(get('M')), valid: get('valid'), note: get('note') };
    });
    await durablePost('finish', { sessionId: state.sessionId, detectionRank: $('detectionRank').value, impactRank: $('impactRank').value, preference: $('preference').value, interview: $('interview').value, manual: adminCode ? manual : [] });
    beginQuestionnaire();
  } catch (error) { toast(error.message); } finally { $('finish').disabled = false; }
}
function restoreSession(saved) {
  Object.assign(state, { sessionId: saved.sessionId, participant: saved.participant, assignment: saved.assignment, materials: saved.materials, questionnaire: saved.questionnaire });
  populateComparisonChoices();
  if (saved.comparison) { $('detectionRank').value = saved.comparison.detectionRank || ''; $('impactRank').value = saved.comparison.impactRank || ''; $('preference').value = saved.comparison.preference || ''; $('interview').value = saved.comparison.interview || ''; }
  if (saved.status === 'completed' || saved.status === 'withdrawn') {
    $('doneSummary').textContent = saved.status === 'completed' ? '此实验已完成并保存。' : '此实验已退出。'; show('done'); return;
  }
  const index = saved.rounds.findIndex(round => !round.completedAt);
  if (index >= 0) {
    beginRound(index);
    const remote = saved.rounds[index].checkpoint;
    const local = JSON.parse(localStorage.getItem(`studyWorking-${state.sessionId}-${index}`) || 'null');
    const checkpoint = local?.clientAt > (remote?.clientAt || '') ? local : remote;
    if (checkpoint) {
      state.working = checkpoint.working; state.roundStartedAt = saved.rounds[index].startedAt || state.roundStartedAt;
      const awayMs = checkpoint.clientAt ? Math.max(0, Date.now() - Date.parse(checkpoint.clientAt)) : 0;
      state.roundStart = performance.now() - Math.min(130000, checkpoint.elapsedMs + awayMs); renderMethod(); tick();
    }
    log('session_resumed'); return;
  }
  if (saved.comparison) beginQuestionnaire();
  else { renderScoring(); show('comparison'); }
}
async function exitStudy() {
  if (!confirm('确定退出实验？已保存的记录会保留，并标记为未完成。')) return;
  clearInterval(state.timer); clearTimeout(checkpointTimer); state.ending = true;
  try { await state.eventQueue; await post('exit', { sessionId: state.sessionId }); localStorage.removeItem('studyResume'); $('doneSummary').textContent = '实验已退出。已保存的记录仍留在主机。'; show('done'); }
  catch (error) { state.ending = false; toast(`退出未保存，请重试：${error.message}`); }
}
function beginQuestionnaire() {
  const startKey = `studySurveyStart-${state.sessionId}`;
  state.surveyStartedAt ||= localStorage.getItem(startKey) || new Date().toISOString();
  localStorage.setItem(startKey, state.surveyStartedAt);
  $('questionnaireTitle').textContent = state.questionnaire.title;
  $('questionnaireIntro').textContent = state.questionnaire.intro;
  renderQuestionnaire(); show('questionnaire');
}
function renderQuestionnaire() {
  const form = $('questionnaireForm'); form.replaceChildren();
  const draft = JSON.parse(localStorage.getItem(`studySurvey-${state.sessionId}`) || '{}');
  for (const question of state.questionnaire.questions) {
    const box = make('fieldset', 'survey-question'); box.dataset.question = question.id;
    box.append(make('legend', '', `${question.id.slice(1).padStart(2, '0')}　${question.title}${question.required ? ' *' : ''}`));
    if (question.type === 'text') { const area = make('textarea', 'edit-field'); area.name = question.id; area.value = draft[question.id] || ''; box.append(area); }
    else for (const option of question.options) {
      const label = make('label', 'survey-option'); const input = make('input'); input.type = question.type === 'multi' ? 'checkbox' : 'radio'; input.name = question.id; input.value = option;
      input.checked = question.type === 'multi' ? (draft[question.id] || []).includes(option) : draft[question.id] === option;
      label.append(input, make('span', '', option)); box.append(label);
      if (option === question.other) { const other = make('input', 'edit-field'); other.name = `${question.id}Other`; other.placeholder = '请填写其他内容'; other.value = draft[`${question.id}Other`] || ''; box.append(other); }
    }
    form.append(box);
  }
  form.addEventListener('change', surveyChanged); form.addEventListener('input', surveyChanged);
  surveyChanged();
}
function collectSurvey() {
  const result = {};
  for (const q of state.questionnaire.questions) {
    const controls = [...$('questionnaireForm').querySelectorAll(`[name="${q.id}"]`)];
    result[q.id] = q.type === 'multi' ? controls.filter(input => input.checked).map(input => input.value) : q.type === 'text' ? controls[0].value : controls.find(input => input.checked)?.value || '';
    if (q.other) result[`${q.id}Other`] = $('questionnaireForm').querySelector(`[name="${q.id}Other"]`).value;
  }
  return result;
}
function surveyChanged(event) {
  const q5 = $('questionnaireForm').querySelector('[data-question="q5"]');
  if (event?.target?.type === 'checkbox' && event.target.name === 'q5' && event.target.checked) {
    for (const input of q5.querySelectorAll('input[type="checkbox"]:checked')) {
      if (input !== event.target && (input.value === '没有偏好（单选）' || event.target.value === '没有偏好（单选）')) input.checked = false;
    }
    if (q5.querySelectorAll('input[type="checkbox"]:checked').length > 2) { event.target.checked = false; toast('第 5 题最多选两项'); }
  }
  const answers = collectSurvey(); localStorage.setItem(`studySurvey-${state.sessionId}`, JSON.stringify(answers));
  const visible = answers.q1 === '0 天（跳至第 5 题）' ? ['q1','q5'] : answers.q3 === '没遇到过／想不起来（跳至第 5 题）' ? ['q1','q2','q3','q5'] : ['q1','q2','q3','q4','q5','q6'];
  for (const box of $('questionnaireForm').children) box.classList.toggle('hidden', !visible.includes(box.dataset.question));
}
async function submitQuestionnaire() {
  const answers = collectSurvey();
  $('submitQuestionnaire').disabled = true; $('questionnaireStatus').textContent = '正在发送并等待主机确认…';
  try {
    await post('questionnaire', { sessionId: state.sessionId, startedAt: state.surveyStartedAt, answers });
    localStorage.removeItem(`studySurvey-${state.sessionId}`); localStorage.removeItem(`studySurveyStart-${state.sessionId}`); localStorage.removeItem('studyResume');
    $('doneSummary').textContent = `${state.participant} 的三轮记录及问卷已由主机确认保存。感谢参与。`;
    show('done');
  } catch (error) { $('questionnaireStatus').textContent = `提交失败，答案已留在此浏览器，请检查网络并重试：${error.message}`; }
  finally { $('submitQuestionnaire').disabled = false; }
}
async function download(route, filename) {
  try {
    const response = await fetch(`/api/${route}`, { headers: { 'X-Study-Code': code, 'X-Study-Admin': adminCode } });
    if (!response.ok) { const error = await response.json(); throw new Error(error.error || '导出失败'); }
    const blob = await response.blob(); const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { toast(error.message); }
}
init();
