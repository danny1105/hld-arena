// Trainer policy: explicit and separate from the final reviewer's (which is fixed to Sonnet High).
export const TRAINER_MODEL = 'sonnet';
export const TRAINER_EFFORTS = ['medium', 'low'] as const; // High is reserved for the final review
export type TrainerEffort = (typeof TRAINER_EFFORTS)[number];
export const DEFAULT_TRAINER_EFFORT: TrainerEffort = 'medium';
export const TRAINER_PROMPT_VERSION = 'trainer.v2';
export const TRAINER_SCHEMA_VERSION = 'trainer.v2';
export const MAX_DEPTH = 3;
export const HISTORY_ITEMS = 5;          // previous hints sent to the model
export const HISTORY_ITEM_CHARS = 500;   // per-hint cap on transmitted text

export const ACTIONS = ['hint', 'deeper', 'direction'] as const;
export type TrainerAction = (typeof ACTIONS)[number];
