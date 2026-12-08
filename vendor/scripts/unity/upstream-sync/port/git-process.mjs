import * as child from 'node:child_process'
import { createHash } from 'node:crypto'

const options = (value = {}) => ({
  ...value,
  env: { ...(value.env ?? process.env), GIT_NO_REPLACE_OBJECTS: '1' }
})
function objectId(command, prefix, ref, opts) {
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) {
    return ref
  }
  return child
    .execFileSync(
      command,
      [...prefix, 'rev-parse', '--verify', '--end-of-options', ref],
      options({ ...opts, encoding: 'utf8', input: undefined })
    )
    .trim()
}
export function verifyObject(oid, type, bytes) {
  const algorithm = /^[0-9a-f]{40}$/.test(oid)
    ? 'sha1'
    : /^[0-9a-f]{64}$/.test(oid)
      ? 'sha256'
      : null
  if (
    !algorithm ||
    createHash(algorithm).update(`${type} ${bytes.length}\0`).update(bytes).digest('hex') !== oid
  ) {
    throw new Error(`Git object content mismatch: ${oid}`)
  }
  return bytes
}
function verify(command, args, opts, output) {
  const input = opts?.input
  const show = args.indexOf('show')
  if (show !== -1 && args.length === show + 2 && args[show + 1].includes(':') && output != null) {
    const oid = child
      .execFileSync(
        command,
        [...args.slice(0, show), 'rev-parse', '--verify', '--end-of-options', args[show + 1]],
        options({ ...opts, encoding: 'utf8', input: undefined })
      )
      .trim()
    verifyObject(oid, 'blob', Buffer.isBuffer(output) ? output : Buffer.from(output))
  }
  const at = args.indexOf('cat-file')
  if (at === -1 || output == null) {
    return
  }
  const mode = args[at + 1]
  const raw = Buffer.isBuffer(output) ? output : Buffer.from(output)
  if (['blob', 'commit', 'tree', 'tag'].includes(mode)) {
    verifyObject(objectId(command, args.slice(0, at), args[at + 2], opts), mode, raw)
  } else if (mode === '--batch') {
    let offset = 0
    for (const oid of String(input ?? '')
      .trim()
      .split('\n')
      .filter(Boolean)) {
      const end = raw.indexOf(10, offset)
      const [actual, type, length] = raw.subarray(offset, end).toString().split(' ')
      if (
        end >= offset &&
        actual === oid &&
        ['missing', 'ambiguous'].includes(type) &&
        length === undefined
      ) {
        offset = end + 1
        continue
      }
      const size = Number(length)
      if (
        end < offset ||
        actual !== oid ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        end + size + 1 >= raw.length ||
        raw[end + size + 1] !== 10
      ) {
        throw new Error(`Git object framing mismatch: ${oid}`)
      }
      verifyObject(oid, type, raw.subarray(end + 1, end + 1 + size))
      offset = end + size + 2
    }
    if (offset !== raw.length) {
      throw new Error('Git object trailing data')
    }
  }
}
export function spawnSync(command, args, opts) {
  const result = child.spawnSync(command, args, options(opts))
  if (result.status === 0) {
    verify(command, args, opts, result.stdout)
  }
  return result
}
export function execFileSync(command, args, opts) {
  const result = child.execFileSync(command, args, options(opts))
  verify(command, args, opts, result)
  return result
}
export function spawn(command, args, opts) {
  return child.spawn(command, args, options(opts))
}
