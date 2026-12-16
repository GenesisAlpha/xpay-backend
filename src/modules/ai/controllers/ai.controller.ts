import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import { createRateLimiter } from '../../../middleware/rate-limit.middleware';
import {
  getXpIAStatus,
  sendXpIAChat,
  XpIAMessage
} from '../services/openrouter.service';

const MAX_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 4000;
const MAX_TOTAL_CHARACTERS = 16000;
const supportedLanguages = new Set(['en', 'es', 'fr', 'pt']);

export const chatRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: (() => {
    const value = process.env.XPIA_RATE_LIMIT_PER_MINUTE?.trim();
    const parsed = value ? Number(value) : NaN;
    return Number.isFinite(parsed) ? Math.min(60, Math.max(1, Math.floor(parsed))) : 10;
  })(),
  keyPrefix: 'xpia-chat'
});

function validateMessages(value: unknown): XpIAMessage[] | string {
  if (!Array.isArray(value)) return 'O campo messages deve ser um array.';
  if (value.length === 0) return 'Envie pelo menos uma mensagem.';
  if (value.length > MAX_MESSAGES) {
    return `O histórico não pode ultrapassar ${MAX_MESSAGES} mensagens.`;
  }

  const messages: XpIAMessage[] = [];
  let totalCharacters = 0;

  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return 'Formato de mensagem inválido.';
    }

    const { role, content: rawContent } = item as Record<string, unknown>;
    if (role !== 'user' && role !== 'assistant') {
      return 'Apenas mensagens user e assistant são permitidas.';
    }

    const content = typeof rawContent === 'string' ? rawContent.trim() : '';
    if (!content) return 'O conteúdo da mensagem é obrigatório.';
    if (content.length > MAX_MESSAGE_LENGTH) {
      return `Cada mensagem pode ter no máximo ${MAX_MESSAGE_LENGTH} caracteres.`;
    }

    totalCharacters += content.length;
    if (totalCharacters > MAX_TOTAL_CHARACTERS) {
      return `O histórico pode ter no máximo ${MAX_TOTAL_CHARACTERS} caracteres.`;
    }

    messages.push({ role, content });
  }

  if (messages[messages.length - 1].role !== 'user') {
    return 'A última mensagem do histórico deve ser do utilizador.';
  }

  return messages;
}

export async function chat(req: Request, res: Response) {
  const { enabled, available } = getXpIAStatus();
  if (!available) {
    return res.status(503).json({
      success: false,
      error: {
        code: enabled ? 'XPIA_UNCONFIGURED' : 'XPIA_DISABLED',
        message: 'O chat generativo da XpIA está indisponível.'
      }
    });
  }

  const messages = validateMessages(req.body?.messages);
  if (typeof messages === 'string') {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_MESSAGES', message: messages }
    });
  }

  const language = typeof req.body?.locale === 'string'
    ? req.body.locale.split('-')[0].toLowerCase()
    : '';

  try {
    const result = await sendXpIAChat({
      messages,
      language: supportedLanguages.has(language) ? language : undefined
    });

    return res.status(200).json({
      success: true,
      data: {
        response: result.response,
        messageId: result.requestId || randomUUID(),
        model: result.model,
        finishReason: result.finishReason,
        usage: {
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          totalTokens: result.usage.totalTokens
        }
      }
    });
  } catch {
    console.error('[XPIA_CHAT_ERROR]');
    return res.status(502).json({
      success: false,
      error: {
        code: 'XPIA_PROVIDER_ERROR',
        message: 'A XpIA está temporariamente indisponível. Tente novamente ou utilize os canais de suporte.'
      },
      support: {
        telegram: '@XPay_Manager',
        email: 'contact@xpay.expert',
        whatsapp: '+55 62 99288-7416'
      }
    });
  }
}

export function status(_req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    success: true,
    data: { name: 'XpIA', ...getXpIAStatus() }
  });
}
