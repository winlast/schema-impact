export const actions = {
  impact: 'Показать последствия',
  evidence: 'Показать строки',
  repair: 'Сравнить исправления'
};

export async function plan(question, remoteEnabled) {
  if (!remoteEnabled) return { action: infer(question), model: 'локальный классификатор' };
  try {
    const response = await fetch('/api/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }), signal: AbortSignal.timeout(13000)
    });
    if (response.ok) {
      const { action, model } = await response.json();
      if (Object.hasOwn(actions, action)) return { action, model };
    }
  } catch {
    // The local rules keep the inspection available if the model times out.
  }
  return { action: infer(question), model: 'локальный классификатор' };
}
import { infer } from './intent.js';
