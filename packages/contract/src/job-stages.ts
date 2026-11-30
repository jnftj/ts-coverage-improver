// Active improvements reserve their file. Running jobs also reserve their repository.
export const runningStages = [
  'preparing',
  'measuring',
  'generating',
  'verifying',
  'publishing',
] as const;
export const activeStages = ['queued', ...runningStages] as const;
export const jobStages = [
  ...activeStages,
  'preview ready',
  'PR already open',
  'PR opened',
  'PR updated',
  'scanned',
  'failed',
  'cancelled',
] as const;

export type Stage = (typeof jobStages)[number];
export type ActiveStage = (typeof activeStages)[number];
export type RunningStage = (typeof runningStages)[number];

export function isActiveStage(stage: Stage): stage is ActiveStage {
  return (activeStages as readonly Stage[]).includes(stage);
}
