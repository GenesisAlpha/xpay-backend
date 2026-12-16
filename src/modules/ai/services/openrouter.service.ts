import { XPIA_SYSTEM_PROMPT } from '../prompts/xpia.system-prompt';

export type XpIARole = 'user' | 'assistant';

export interface XpIAMessage {
  role: XpIARole;
  content: string;
}

export interface XpIAChatInput {
  messages: XpIAMessage[];
  language?: string;
}

interface OpenRouterUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  cost?: number;
}

interface OpenRouterChoice {
  finish_reason?: string | null;
  native_finish_reason?: string | null;

  message?: {
    role?: string;
    content?: string | null;
    refusal?: string | null;
  };

  error?: { code?: number | string };
}

interface OpenRouterResponse {
  id?: string;
  model?: string;
  choices?: OpenRouterChoice[];
  usage?: OpenRouterUsage;

  error?: { code?: number | string };
}

export interface XpIAChatResult {
  response: string;
  model: string;
  requestId: string | null;
  finishReason: string | null;

  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cost: number | null;
  };
}

const OPENROUTER_URL =
  'https://openrouter.ai/api/v1/chat/completions';

const getNumberEnv = (
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
): number => {
  const parsed = Number(process.env[name]);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(maximum, Math.max(minimum, parsed));
};

const getModels = (): string[] => {
  const primary =
    process.env.OPENROUTER_MODEL?.trim();

  const fallbacks = String(
    process.env.OPENROUTER_FALLBACK_MODELS || ''
  )
    .split(',')
    .map(model => model.trim())
    .filter(Boolean);

  return Array.from(
    new Set([primary, ...fallbacks].filter(Boolean) as string[])
  );
};

export function getXpIAStatus() {
  const enabled = process.env.XPIA_ENABLED?.trim().toLowerCase() === 'true';
  const configured = Boolean(process.env.OPENROUTER_API_KEY?.trim() && getModels().length);
  return { enabled, configured, available: enabled && configured };
}

const parseResponse = (
  rawText: string,
  status: number
): OpenRouterResponse => {
  if (!rawText.trim()) {
    throw new Error(
      `OpenRouter devolveu resposta vazia. HTTP ${status}.`
    );
  }

  try {
    return JSON.parse(rawText) as OpenRouterResponse;
  } catch {
    throw new Error(
      `OpenRouter devolveu resposta inválida. HTTP ${status}.`
    );
  }
};

const isRetryable = (
  status: number,
  data: OpenRouterResponse
): boolean => {
  const code = Number(data.error?.code || status);

  return (
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status >= 500 ||
    code === 429
  );
};

export const sendXpIAChat = async (
  input: XpIAChatInput
): Promise<XpIAChatResult> => {
  const apiKey =
    process.env.OPENROUTER_API_KEY?.trim();

  const models = getModels();

  if (!apiKey) {
    throw new Error(
      'OPENROUTER_API_KEY não configurada.'
    );
  }

  if (models.length === 0) {
    throw new Error(
      'Nenhum modelo OpenRouter foi configurado.'
    );
  }

  const timeoutMs = getNumberEnv(
    'OPENROUTER_TIMEOUT_MS',
    45000,
    5000,
    120000
  );

  const maxTokens = getNumberEnv(
    'OPENROUTER_MAX_TOKENS',
    1000,
    100,
    4000
  );

  const temperature = getNumberEnv(
    'OPENROUTER_TEMPERATURE',
    0.4,
    0,
    2
  );

  const requestMessages = [
    {
      role: 'system' as const,
      content: input.language
        ? `${XPIA_SYSTEM_PROMPT}\n\nIdioma solicitado: ${input.language}`
        : XPIA_SYSTEM_PROMPT
    },
    ...input.messages
  ];

  let lastError =
    'Nenhum provider OpenRouter respondeu.';

  for (const model of models) {
    const abortController = new AbortController();

    const timeout = setTimeout(() => {
      abortController.abort();
    }, timeoutMs);

    try {
      const requestBody = {
        model,
        messages: requestMessages,
        temperature,
        max_tokens: maxTokens,
        stream: false
      };

      const response = await fetch(
        OPENROUTER_URL,
        {
          method: 'POST',

          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'HTTP-Referer':
              process.env.OPENROUTER_SITE_URL?.trim() ||
              'https://xpay.expert',
            'X-OpenRouter-Title':
              process.env.OPENROUTER_APP_TITLE?.trim() ||
              'XPay XpIA'
          },

          body: JSON.stringify(requestBody),

          signal: abortController.signal
        }
      );

      const rawText = await response.text();

      const data = parseResponse(
        rawText,
        response.status
      );

      if (!response.ok || data.error) {
        lastError = `OpenRouter respondeu HTTP ${response.status}.`;

        console.error(
          '[OPENROUTER_MODEL_ERROR]',
          {
            model,
            status: response.status
          }
        );

        if (isRetryable(response.status, data)) {
          continue;
        }

        break;
      }

      const choice = data.choices?.[0];

      if (choice?.error) {
        lastError = 'O provider recusou a geração.';

        console.error(
          '[OPENROUTER_CHOICE_ERROR]',
          {
            model
          }
        );

        continue;
      }

      const content =
        choice?.message?.content?.trim();

      if (!content) {
        lastError = 'O provider não devolveu conteúdo.';

        console.error(
          '[OPENROUTER_EMPTY_CONTENT]',
          {
            model,
            finishReason: choice?.finish_reason || null
          }
        );

        continue;
      }

      return {
        response: content,

        model:
          data.model ||
          model,

        requestId:
          data.id ||
          null,

        finishReason:
          choice?.finish_reason ||
          choice?.native_finish_reason ||
          null,

        usage: {
          promptTokens: Number(
            data.usage?.prompt_tokens ?? 0
          ),

          completionTokens: Number(
            data.usage?.completion_tokens ?? 0
          ),

          totalTokens: Number(
            data.usage?.total_tokens ?? 0
          ),

          cost:
            data.usage?.cost === undefined
              ? null
              : Number(data.usage.cost)
        }
      };
    } catch (error) {
      if (
        error instanceof Error &&
        error.name === 'AbortError'
      ) {
        lastError =
          `Timeout ao utilizar o modelo ${model}.`;

        console.error(
          '[OPENROUTER_MODEL_TIMEOUT]',
          model
        );

        continue;
      }

      if (error instanceof Error) {
        lastError = error.message;
      } else {
        lastError =
          'Erro desconhecido ao comunicar com a OpenRouter.';
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error(lastError);
};
