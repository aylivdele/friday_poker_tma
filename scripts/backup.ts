// Бэкап базы вручную: выгрузка уходит в Telegram получателям из BACKUP_TELEGRAM_RECIPIENTS.
// Запуск: pnpm backup              — отправить сейчас
//         pnpm backup --scheduled  — как по расписанию: только если плановый бэкап этой недели ещё не ушёл
import process from 'node:process'
import { closeDb } from '@/core/db'
import { parseRecipients, runScheduledBackup, sendBackup } from '@/server/backup'

async function main() {
  if (process.argv.includes('--scheduled')) {
    console.warn(`Плановый бэкап: ${await runScheduledBackup()}`)
    return
  }
  const entries = parseRecipients(process.env.BACKUP_TELEGRAM_RECIPIENTS)
  if (entries.length === 0) {
    throw new Error('Не заданы получатели: добавьте BACKUP_TELEGRAM_RECIPIENTS в .env')
  }
  const result = await sendBackup(entries)
  console.warn(JSON.stringify(result, null, 2))
  if (!result.delivered) {
    process.exitCode = 1
  }
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  // Закрываем базу и даём процессу завершиться самому
  .finally(() => closeDb())
