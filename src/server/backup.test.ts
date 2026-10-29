import { gzipSync } from 'node:zlib'
import { ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import { lastScheduledBackup, parseBackup, parseRecipients, serializeBackup } from './backup'

// Москва — UTC+3 круглый год
const msk = (month: number, day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, month, day, hour - 3, minute))

describe('lastScheduledBackup — воскресенье 23:00 по Москве', () => {
  it.each([
    ['воскресенье 23:30 → это воскресенье', msk(10, 1, 23, 30), msk(10, 1, 23)],
    ['воскресенье 23:00 ровно → это воскресенье', msk(10, 1, 23), msk(10, 1, 23)],
    ['воскресенье 22:59 → прошлое воскресенье', msk(10, 1, 22, 59), msk(9, 25, 23)],
    ['понедельник 00:30 → вчерашнее воскресенье', msk(10, 2, 0, 30), msk(10, 1, 23)],
    ['среда → прошлое воскресенье', msk(9, 28, 12), msk(9, 25, 23)],
    ['суббота → воскресенье неделю назад', msk(9, 31, 23, 59), msk(9, 25, 23)],
  ])('%s', (_, now, expected) => {
    expect(lastScheduledBackup(now).toISOString()).toBe(expected.toISOString())
  })
})

describe('parseRecipients', () => {
  it('id и имена через запятую, точку с запятой или пробел', () => {
    expect(parseRecipients(' 123456789, @alice;bob  -100500 ')).toEqual(['123456789', '@alice', 'bob', '-100500'])
  })

  it('пусто — бэкап выключен', () => {
    expect(parseRecipients(undefined)).toEqual([])
    expect(parseRecipients('  ')).toEqual([])
  })
})

describe('serializeBackup / parseBackup', () => {
  it('сохраняет ObjectId и даты', () => {
    const id = new ObjectId()
    const date = new Date(Date.UTC(2026, 9, 2, 20))
    const file = parseBackup(serializeBackup({ games: [{ _id: id, createdAt: 1, finishedAt: date, title: 'Финал' }] }, date))
    const [game] = file.collections.games
    expect(game._id).toBeInstanceOf(ObjectId)
    expect(game._id.equals(id)).toBe(true)
    expect(game.finishedAt).toEqual(date)
    // Числа приходят с исходным типом BSON (Int32, Double) — в базу вставятся ровно такими же
    expect(Number(game.createdAt)).toBe(1)
    expect(file.createdAt).toBe(date.toISOString())
  })

  it('чужой файл не принимает', () => {
    expect(() => parseBackup(gzipSync('{"a":1}'))).toThrow(/не бэкап/)
  })
})
