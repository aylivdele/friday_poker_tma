import process from 'node:process'
import { botToken } from './auth'

// В автотестах подменяется на локальную заглушку
const API_URL = process.env.TELEGRAM_API_URL || 'https://api.telegram.org'

export type SendResult = 'sent' | 'blocked' | 'failed'

export interface InlineButton {
  text: string
  url?: string
  web_app?: { url: string }
}

// Bot API принимает файлы до 50 МБ
export const TELEGRAM_FILE_LIMIT = 50 * 1024 * 1024

async function readFailure(response: Response, chatId: number, method: string): Promise<SendResult> {
  const data = await response.json().catch(() => null) as { description?: string } | null
  if (response.status === 403 || /chat not found/i.test(data?.description ?? '')) {
    return 'blocked'
  }
  console.error(`Telegram ${method} to ${chatId} failed: ${response.status} ${data?.description ?? ''}`)
  return 'failed'
}

// Файл от бота (бэкапы базы). Подпись — HTML, до 1024 символов
export async function sendTelegramDocument(chatId: number, file: { data: Uint8Array, filename: string }, caption: string): Promise<SendResult> {
  try {
    const form = new FormData()
    form.append('chat_id', String(chatId))
    form.append('caption', caption)
    form.append('parse_mode', 'HTML')
    form.append('document', new Blob([file.data as Uint8Array<ArrayBuffer>], { type: 'application/gzip' }), file.filename)
    const response = await fetch(`${API_URL}/bot${botToken()}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) })
    return response.ok ? 'sent' : await readFailure(response, chatId, 'sendDocument')
  }
  catch (e) {
    console.error(`Telegram sendDocument to ${chatId} failed`, e)
    return 'failed'
  }
}

/*
 * Личное сообщение от бота. «blocked» — бот не может писать пользователю: тот не разрешил
 * сообщения, не запускал бота или заблокировал его. Ошибки сети не роняют вызывающего.
 */
export async function sendTelegramMessage(chatId: number, text: string, button?: InlineButton): Promise<SendResult> {
  try {
    const response = await fetch(`${API_URL}/bot${botToken()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(button ? { reply_markup: { inline_keyboard: [[button]] } } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    return response.ok ? 'sent' : await readFailure(response, chatId, 'sendMessage')
  }
  catch (e) {
    console.error(`Telegram sendMessage to ${chatId} failed`, e)
    return 'failed'
  }
}
