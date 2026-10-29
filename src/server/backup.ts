import type { Document } from 'mongodb'
import type { Buffer } from 'node:buffer'
import process from 'node:process'
import { gunzipSync, gzipSync } from 'node:zlib'
import { BSON } from 'mongodb'
import { getDb } from '@/core/db'
import { escapeRegex } from './http'
import { sendTelegramDocument, sendTelegramMessage, TELEGRAM_FILE_LIMIT } from './telegramBot'

/*
 * Еженедельный бэкап базы в Telegram: выгрузка всех коллекций в сжатый Extended JSON
 * (сохраняет ObjectId и даты) уходит файлом каждому получателю из BACKUP_TELEGRAM_RECIPIENTS.
 * На диск ничего не пишется. Восстановление — scripts/restore-backup.ts.
 */

export const BACKUP_FORMAT = 'friday-poker-backup/1'

// Сессии входа из браузера не нужны для восстановления: после него просто войдут заново
const SKIPPED_COLLECTIONS = new Set(['sessions'])

export interface BackupFile {
  format: string
  createdAt: string
  collections: Record<string, Document[]>
}

export function serializeBackup(collections: Record<string, Document[]>, createdAt: Date): Buffer {
  const file: BackupFile = { format: BACKUP_FORMAT, createdAt: createdAt.toISOString(), collections }
  return gzipSync(BSON.EJSON.stringify(file, { relaxed: false }))
}

export function parseBackup(data: Uint8Array): BackupFile {
  const file = BSON.EJSON.parse(gunzipSync(data).toString('utf8'), { relaxed: false }) as BackupFile
  if (file?.format !== BACKUP_FORMAT || typeof file.collections !== 'object') {
    throw new Error('Это не бэкап Friday Poker или формат не поддерживается')
  }
  return file
}

/* ===== Расписание: каждое воскресенье в 23:00 по Москве ===== */

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000
const BACKUP_WEEKDAY = 0
const BACKUP_HOUR_MSK = 23

// Последний плановый момент бэкапа не позже now
export function lastScheduledBackup(now: Date): Date {
  const msk = new Date(now.getTime() + MSK_OFFSET_MS)
  const daysBack = (msk.getUTCDay() - BACKUP_WEEKDAY + 7) % 7
  let slot = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() - daysBack, BACKUP_HOUR_MSK) - MSK_OFFSET_MS
  if (slot > now.getTime()) {
    slot -= 7 * 24 * 60 * 60 * 1000
  }
  return new Date(slot)
}

/* ===== Получатели ===== */

// «123456789, @alice; bob» → ['123456789', '@alice', 'bob']
export function parseRecipients(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
}

// Числа — id чатов Telegram; имена (@username) ищем среди игроков приложения
export async function resolveRecipients(entries: string[]) {
  const chatIds: number[] = []
  const unknown: string[] = []
  const db = await getDb()
  for (const entry of entries) {
    if (/^-?\d+$/.test(entry)) {
      chatIds.push(Number(entry))
      continue
    }
    const username = entry.replace(/^@/, '')
    const player = await db.players.findOne({ username: { $regex: `^${escapeRegex(username)}$`, $options: 'i' }, telegramId: { $exists: true } })
    if (player?.telegramId) {
      chatIds.push(player.telegramId)
    }
    else {
      unknown.push(entry)
    }
  }
  return { chatIds: [...new Set(chatIds)], unknown }
}

/* ===== Выгрузка и отправка ===== */

export async function createBackup(now = new Date()) {
  const db = (await getDb()).client
  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map(c => c.name)
    .filter(name => !SKIPPED_COLLECTIONS.has(name) && !name.startsWith('system.'))
    .sort()
  const collections: Record<string, Document[]> = {}
  for (const name of names) {
    collections[name] = await db.collection(name).find().sort({ _id: 1 }).toArray()
  }
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(now)
  return {
    data: serializeBackup(collections, now),
    filename: `friday-poker-${day}.json.gz`,
    counts: Object.fromEntries(names.map(name => [name, collections[name].length])),
  }
}

function backupCaption(backup: Awaited<ReturnType<typeof createBackup>>, now: Date) {
  const date = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Europe/Moscow', day: 'numeric', month: 'long', year: 'numeric' }).format(now)
  const size = backup.data.length < 1024 * 1024 ? `${Math.max(1, Math.round(backup.data.length / 1024))} КБ` : `${(backup.data.length / 1024 / 1024).toFixed(1)} МБ`
  const counts = ['players', 'games'].filter(name => name in backup.counts).map(name => `${name === 'players' ? 'игроков' : 'игр'} ${backup.counts[name]}`)
  return [
    `🗄 <b>Бэкап Friday Poker</b> · ${date}`,
    [...counts, size].join(' · '),
    'Восстановление: <code>pnpm restore-backup путь/к/файлу --drop</code>',
  ].join('\n')
}

export type BackupDelivery = Record<number, 'sent' | 'blocked' | 'failed'>

// Делает бэкап и рассылает его; возвращает, кому дошло
export async function sendBackup(entries: string[], now = new Date()) {
  const { chatIds, unknown } = await resolveRecipients(entries)
  for (const entry of unknown) {
    console.error(`Backup recipient not found: ${entry} (нужен id чата или @username игрока, который запускал бота)`)
  }
  const backup = await createBackup(now)
  const delivery: BackupDelivery = {}
  for (const chatId of chatIds) {
    delivery[chatId] = backup.data.length < TELEGRAM_FILE_LIMIT
      ? await sendTelegramDocument(chatId, backup, backupCaption(backup, now))
      : await sendTelegramMessage(chatId, `🗄 Бэкап Friday Poker не отправлен: файл ${(backup.data.length / 1024 / 1024).toFixed(1)} МБ больше лимита Telegram (50 МБ)`)
  }
  const delivered = Object.values(delivery).includes('sent') && backup.data.length < TELEGRAM_FILE_LIMIT
  return { delivered, delivery, unknown, counts: backup.counts, size: backup.data.length, filename: backup.filename }
}

/* ===== Плановый запуск ===== */

interface BackupMeta {
  _id: string
  lastAt: Date
}

function recipientsFromEnv() {
  return parseRecipients(process.env.BACKUP_TELEGRAM_RECIPIENTS)
}

/*
 * Если плановый момент прошёл, а бэкапа после него не было, — делает и рассылает.
 * Отметка в базе ставится до отправки: так два процесса (или перезапуск посреди отправки)
 * не разошлют бэкап дважды. Если не дошло никому, отметка откатывается и попытка повторится.
 */
export async function runScheduledBackup(now = new Date()) {
  const entries = recipientsFromEnv()
  if (entries.length === 0) {
    return 'disabled' as const
  }
  const due = lastScheduledBackup(now)
  const meta = (await getDb()).client.collection<BackupMeta>('meta')
  await meta.updateOne({ _id: 'backup' }, { $setOnInsert: { lastAt: new Date(0) } }, { upsert: true })
  const claimed = await meta.findOneAndUpdate({ _id: 'backup', lastAt: { $lt: due } }, { $set: { lastAt: now } })
  if (!claimed) {
    return 'up-to-date' as const
  }
  try {
    const result = await sendBackup(entries, now)
    if (!result.delivered) {
      throw new Error(`не доставлен ни одному получателю: ${JSON.stringify(result.delivery)}`)
    }
    return 'sent' as const
  }
  catch (e) {
    await meta.updateOne({ _id: 'backup', lastAt: now }, { $set: { lastAt: claimed.lastAt } })
    console.error('Weekly backup failed', e)
    return 'failed' as const
  }
}

const CHECK_INTERVAL_MS = 15 * 60 * 1000

// Запускается при старте сервера: проверяет сразу и потом каждые 15 минут
export function startBackupSchedule() {
  if (recipientsFromEnv().length === 0) {
    return
  }
  const check = () => runScheduledBackup().catch(e => console.error('Weekly backup check failed', e))
  void check()
  setInterval(check, CHECK_INTERVAL_MS).unref()
}
