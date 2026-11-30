export function metricsForRound(session, index) {
  const taskId = session.assignment[index]?.taskId;
  const task = session.materials.tasks.find(item => item.id === taskId);
  const events = session.events.filter(event => event.round === index);
  const first = predicate => events.find(predicate)?.elapsedMs ?? '';
  const edits = events.filter(event => ['step_edit', 'step_add', 'step_delete', 'edge_add', 'edge_delete', 'option_apply'].includes(event.type));
  const result = session.rounds[index] || {};
  const firstAction = events.find(event => !['round_start', 'page_hidden', 'page_visible', 'network_restored', 'session_resumed'].includes(event.type));
  const gaps = events.slice(1).map((event, i) => Math.max(0, event.elapsedMs - events[i].elapsedMs));
  return {
    participant: session.participant,
    sessionId: session.id,
    materialsVersion: session.materials.version,
    finishedAt: session.finishedAt || '',
    round: index + 1,
    mode: session.assignment[index]?.mode || '',
    taskId: taskId || '',
    startedAt: session.startedAt,
    demoVersion: session.demoVersion || 'study-1',
    sessionStatus: session.status || (session.finishedAt ? 'completed' : 'incomplete'),
    roundStartedAt: result.startedAt || '',
    roundCompletedAt: result.completedAt || '',
    durationMs: result.durationMs ?? '',
    activeOperationMs: 'NA',
    systemWaitMs: 'NA',
    firstActionMs: firstAction?.elapsedMs ?? '',
    interactionCount: events.filter(event => !['round_start', 'page_hidden', 'page_visible'].includes(event.type)).length,
    modificationCount: edits.length,
    idleGapsOver30s: gaps.filter(gap => gap >= 30000).length,
    maxInteractionGapMs: gaps.length ? Math.max(...gaps) : '',
    firstStepOpenMs: first(event => event.type === 'step_open'),
    firstTargetViewMs: first(event => event.type === 'step_open' && event.target === task?.errorStepId),
    firstAnyEditMs: first(event => ['step_edit_start', 'step_add', 'step_delete', 'edge_add', 'edge_delete', 'option_apply'].includes(event.type)),
    firstCommittedModificationMs: first(event => edits.includes(event)),
    firstErrorTargetEditMs: first(event => ['step_edit_start', 'option_apply', 'step_delete'].includes(event.type) && event.target === task?.errorStepId),
    firstErrorTargetCommittedMs: first(event => ['step_edit', 'option_apply', 'step_delete'].includes(event.type) && event.target === task?.errorStepId),
    firstCorrectItemEditMs: first(event => ['step_edit_start', 'step_delete'].includes(event.type) && event.target === task?.correctStepId),
    editedStepCount: new Set(events.filter(event => event.type === 'step_edit_start').map(event => event.target)).size,
    editEvents: edits.length,
    edgeChanges: events.filter(event => ['edge_add', 'edge_delete'].includes(event.type)).length,
    nodeMoves: events.filter(event => event.type === 'node_move').length,
    moduleOpens: events.filter(event => event.type === 'module_open').length,
    impactViews: events.filter(event => event.type === 'impact_view').length,
    optionApplies: events.filter(event => event.type === 'option_apply').length,
    warningViews: events.filter(event => event.type === 'warning_shown').length,
    warningProceeds: events.filter(event => event.type === 'warning_proceed').length,
    pageHiddenCount: events.filter(event => event.type === 'page_hidden').length,
    errorCount: 'NA',
    undoRedoCount: 'NA',
    aiUsageCount: 'NA',
    aiAcceptanceRate: 'NA',
    aiResponseLatencyMs: 'NA',
    finalErrorStep: result.steps?.find(step => step.id === task?.errorStepId)?.detail ?? '',
    finalCorrectStep: result.steps?.find(step => step.id === task?.correctStepId)?.detail ?? '',
    manualF: result.manual?.F ?? '',
    manualR: result.manual?.R ?? '',
    manualM: result.manual?.M ?? '',
    manualNote: result.manual?.note ?? '',
    valid: result.manual?.valid ?? '',
    detectionRank: session.comparison?.detectionRank ?? '',
    impactRank: session.comparison?.impactRank ?? '',
    preference: session.comparison?.preference ?? '',
    questionnaireSubmittedAt: session.questionnaire?.submittedAt || '',
  };
}

export const CSV_COLUMNS = Object.keys(metricsForRound({
  participant: '', id: '', startedAt: '', assignment: [{ taskId: '', mode: '' }],
  materials: { version: '', tasks: [] }, events: [], rounds: [],
}, 0));

export function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
