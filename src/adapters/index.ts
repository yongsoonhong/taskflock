import type { CliName } from '../types.ts';
import { claude } from './claude.ts';
import { grok, grokPrompt } from './grok.ts';
import type { Adapter } from './types.ts';

/** To support another CLI, implement Adapter and add it here and to CliName. */
export const adapters: Record<CliName, Adapter> = { claude, grok };

export const finalPrompt = (cli: CliName, prompt: string): string => (cli === 'grok' ? grokPrompt(prompt) : prompt);
