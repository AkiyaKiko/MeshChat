import { readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'

// Workers Static Assets caps each file at 25 MiB.
const directory = new URL('../dist/client/tinyasr/', import.meta.url)
const files = await readdir(directory).catch(error => {
  if (error.code === 'ENOENT') return []
  throw error
})
const detector = 'tinylid.bin.gz'
if (files.includes(detector)) await rename(new URL(detector, directory), new URL(detector + '.bin', directory))
for (const name of files.filter(name => name.endsWith('.tzf.gz'))) {
  const file = new URL(name, directory)
  const model = await readFile(file)
  const half = Math.ceil(model.length / 2)
  if (half > 25 * 1024 * 1024) throw new Error(`TinyASR model exceeds the two-part asset budget: ${name}`)
  await Promise.all([
    writeFile(new URL(name + '.part0.bin', directory), model.subarray(0, half)),
    writeFile(new URL(name + '.part1.bin', directory), model.subarray(half)),
  ])
  await unlink(file)
}
