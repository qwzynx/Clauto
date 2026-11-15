import type { AppState, AutopilotEffort, TaskPhase } from '../../../shared/types.ts';

/** A card's way through autopilot, in five stages. The server reports a free-text step; this places it. */
export const STAGES = ['Picked', 'Working', 'Self-check', 'Tests', 'Commit'] as const;

const PHASE_STAGE: Record<TaskPhase, number> = { starting: 0, ideas: 0, working: 1, checking: 2, reviewing: 2, testing: 3, committing: 4 };

/** Which of the five stages a card is in: by its phase when the server says it, else read off the step's words. */
export function stageOf(step: string | undefined | null, phase?: TaskPhase): number {
  if (phase) return PHASE_STAGE[phase];
  const s = (step ?? '').toLowerCase();
  if (!s || s === 'starting' || s.includes('preparing') || s === 'paused') return 0;
  if (s.includes('commit')) return 4;
  if (s.includes('test') || s.includes('finishing') || s.includes('review complete')) return 3;
  if (s.includes('checking') || s.includes('review')) return 2;
  return 1;
}

export const EFFORT_LABEL: Record<AutopilotEffort, string> = { fastest: 'Min', fast: 'Fast', auto: 'Auto', thorough: 'High', max: 'Max' };

/** The card autopilot takes next: the first enabled project, in priority order, with one in This week. */
export function nextCard(s: AppState): { projectId: number; project: string; title: string } | null {
  for (const p of s.projects) {
    if (!p.enabled) continue;
    const next = s.boards.find((b) => b.projectId === p.id)?.next;
    if (next) return { projectId: p.id, project: p.name, title: next };
  }
  return null;
}
