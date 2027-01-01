export interface CaptionParagraph {
  id: string
  roomId: string
  speakerId: string
  name: string
  createdAt: number
  final: string
  partial: string
}

let opening: Promise<IDBDatabase> | undefined

function database() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('meshchat.captions', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('paragraphs', { keyPath: ['roomId', 'createdAt', 'id'] })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch(error => { opening = undefined; throw error })
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('paragraphs', mode)
    const request = run(tx.objectStore('paragraphs'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
  })
}

export async function saveParagraph({ id, roomId, speakerId, name, createdAt, final }: CaptionParagraph) {
  if (!final.trim()) return
  await transaction('readwrite', store => store.put({ id, roomId, speakerId, name, createdAt, final, partial: '' }))
}

export function clearCaptionHistory() {
  return transaction('readwrite', store => store.clear())
}

export const captionPageSize = 35

export async function readCaptionPage(roomId: string, before?: CaptionParagraph) {
  const db = await database()
  return new Promise<CaptionParagraph[]>((resolve, reject) => {
    const range = IDBKeyRange.bound([roomId, 0], before ? [roomId, before.createdAt, before.id] : [roomId, Infinity], false, true)
    const request = db.transaction('paragraphs').objectStore('paragraphs').openCursor(range, 'prev')
    const lines: CaptionParagraph[] = []
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor || lines.length === captionPageSize) { resolve(lines.reverse()); return }
      lines.push(cursor.value)
      cursor.continue()
    }
  })
}
