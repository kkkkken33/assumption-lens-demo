export function visibleQuestions(answers) {
  if (answers.q1 === '0 天（跳至第 5 题）') return ['q1', 'q5'];
  if (answers.q3 === '没遇到过／想不起来（跳至第 5 题）') return ['q1', 'q2', 'q3', 'q5'];
  return ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'];
}

export function validateAnswers(questions, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('问卷格式无效');
  const visible = visibleQuestions(input);
  const result = {};
  for (const question of questions) {
    const answer = input[question.id];
    if (!visible.includes(question.id)) { result[question.id] = null; continue; }
    if (question.type === 'text') {
      if (answer != null && typeof answer !== 'string') throw new Error(`${question.id} 格式无效`);
      result[question.id] = String(answer || '').trim().slice(0, 2000);
    } else if (question.type === 'single') {
      if (!question.options.includes(answer)) throw new Error(`请完成第 ${question.id.slice(1)} 题`);
      result[question.id] = answer;
    } else if (question.type === 'multi') {
      if (!Array.isArray(answer) || !answer.length || answer.length > question.max || new Set(answer).size !== answer.length || answer.some(item => !question.options.includes(item)) || (answer.includes(question.exclusive) && answer.length !== 1)) throw new Error(`第 ${question.id.slice(1)} 题最多选 ${question.max} 项`);
      result[question.id] = answer;
    }
    if (question.other && result[question.id]?.includes?.(question.other)) {
      const detail = input[`${question.id}Other`];
      if (typeof detail !== 'string' || !detail.trim()) throw new Error(`请填写第 ${question.id.slice(1)} 题的“其他”`);
      result[`${question.id}Other`] = detail.trim().slice(0, 500);
    }
  }
  return result;
}
