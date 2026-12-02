// Восстановление базы из бэкапа, присланного ботом.
// Запуск: pnpm restore-backup путь/к/friday-poker-2026-11-01.json.gz [--drop]
// Без --drop восстанавливает только в пустую базу; с --drop заменяет коллекции из бэкапа целиком.
// С сервера, где база в Docker: MONGODB_HOST=127.0.0.1 pnpm restore-backup файл --drop
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { closeDb, getDb } from '@/core/db'
import { parseBackup } from '@/server/backup'
import { runMigrations } from '@/server/migrations'

async function main() {
  const file = process.argv.slice(2).find(arg => !arg.startsWith('--'))
  if (!file) {
    throw new Error('Укажите файл: pnpm restore-backup путь/к/файлу.json.gz [--drop]')
  }
  const drop = process.argv.includes('--drop')
  const backup = parseBackup(readFileSync(file))
  const db = (await getDb()).client
  const names = Object.keys(backup.collections)

  const nonEmpty: string[] = []
  for (const name of names) {
    if (await db.collection(name).countDocuments({}, { limit: 1 }) > 0) {
      nonEmpty.push(name)
    }
  }
  if (nonEmpty.length > 0 && !drop) {
    throw new Error(`В базе ${db.databaseName} уже есть данные (${nonEmpty.join(', ')}). Чтобы заменить их бэкапом, добавьте --drop`)
  }

  console.warn(`Бэкап от ${backup.createdAt} → база ${db.databaseName}`)
  for (const name of names) {
    const docs = backup.collections[name]
    await db.collection(name).deleteMany({})
    if (docs.length > 0) {
      await db.collection(name).insertMany(docs)
    }
    console.warn(`  ${name}: ${docs.length}`)
  }
  // Индексы и миграции данных — как при старте сервера
  await runMigrations()
  console.warn('Готово')
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
  // Закрываем базу и даём процессу завершиться самому
  .finally(() => closeDb())
