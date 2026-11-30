export const ASSIGNMENTS = Object.freeze({
  P01: [['A', '1'], ['B', '2'], ['C', '3']],
  P02: [['B', '3'], ['C', '1'], ['A', '2']],
  P03: [['C', '2'], ['A', '3'], ['B', '1']],
  P04: [['A', '2'], ['B', '3'], ['C', '1']],
  P05: [['B', '1'], ['C', '2'], ['A', '3']],
  P06: [['C', '3'], ['A', '1'], ['B', '2']],
  P07: [['A', '3'], ['B', '1'], ['C', '2']],
  P08: [['B', '2'], ['C', '3'], ['A', '1']],
  P09: [['C', '1'], ['A', '2'], ['B', '3']],
});

export function getAssignment(code) {
  if (ASSIGNMENTS[code]) return ASSIGNMENTS[code].map(([mode, taskId]) => ({ mode, taskId }));
  if (/^TEST(?:-[A-Z0-9]{1,8})?$/.test(code)) return ASSIGNMENTS.P01.map(([mode, taskId]) => ({ mode, taskId }));
  return null;
}
