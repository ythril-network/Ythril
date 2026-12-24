/**
 * The assist model's block as the config stores it (`F-33`). Who may answer a call, and what it costs, is `config/assist-backend.ts`.
 *
 * A leaf: `config/types.ts` names these types, and it took them from the module that reads the config, which put the config types, and every module
 * that names one, into the server's largest import cycle.
 */

/** The wire an assist endpoint speaks. `anthropic` is the Claude API, with an API key (`util/model-chat.ts`). */
export type AssistApi = 'openai' | 'anthropic';

/** One assist endpoint as the config holds it. */
export interface AssistSlotConfig {
  baseUrl?: string;
  model?: string;
  acknowledgedHost?: string;
  acknowledgedHostForConversations?: string;
  /** Which API the endpoint speaks (`F-33.1`): OpenAI-compatible (the default) or the Claude API. */
  api?: AssistApi;
}

/** `tokens` over a rolling `perHours`. */
export interface AssistBudget { tokens: number; perHours: number }

/**
 * The two fields F-33 adds to the stored assist block. `budget`: `tokens` over a rolling `perHours`, binding the
 * primary only. `fallback`: the endpoint that answers when the primary may not — usually a local LLM, which needs no
 * consent; an external one is consented per use like the primary. Its key lives in secrets as `docAssistFallbackApiKey`.
 */
export interface AssistModelExtras { budget?: AssistBudget; fallback?: AssistSlotConfig; api?: AssistApi }
