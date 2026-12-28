export type Clock = () => Date;
export const systemClock: Clock = () => new Date();
export const CASE_STUDY_START = '2026-12-15T09:12:00+05:30';

export function caseStudyTime(value = CASE_STUDY_START) {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) throw new Error('DEMO_CLOCK_START must be a valid timestamp');
  return time;
}

export function runningClock(start?: string, elapsed = () => performance.now()): Clock {
  if (start === undefined) return systemClock;
  const base = caseStudyTime(start).getTime();
  const began = elapsed();
  return () => new Date(base + elapsed() - began);
}
