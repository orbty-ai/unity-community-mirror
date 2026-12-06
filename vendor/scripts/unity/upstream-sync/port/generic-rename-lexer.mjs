// Text classification and a lossless JS/TS lexer for the generic rename (see generic-rename.mjs).
// JS/TS lexer for literal-preserving exceptions: splits text into code, literal (string / template text /
// regex contents / comments) and specifier (relative module path in import, require, vi.mock...) runs.
const SPECIFIER_BEFORE =
  /(?:\bfrom|\bimport|\bexport\s*\*\s*from|\b(?:require|import|mock|doMock|importActual|resolve)\s*\()\s*$/
const REGEX_AFTER =
  /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase|\bdo|\belse|\bin|\bof)\s*$/
export function segments(text) {
  const out = []
  let code = ''
  const flush = () => {
    if (code) {
      out.push({ kind: 'code', text: code })
      code = ''
    }
  }
  const literal = (t) => {
    flush()
    out.push({ kind: 'literal', text: t })
  }
  let i = 0
  const n = text.length
  const readQuoted = (q) => {
    let j = i + 1
    while (j < n && text[j] !== q && text[j] !== '\n') {
      j += text[j] === '\\' ? 2 : 1
    }
    return j + 1
  }
  const lexTemplate = () => {
    // text[i] === '`'
    let start = i
    i++
    while (i < n) {
      if (text[i] === '\\') {
        i += 2
      } else if (text[i] === '`') {
        i++
        literal(text.slice(start, i))
        return
      } else if (text[i] === '$' && text[i + 1] === '{') {
        literal(text.slice(start, i + 2))
        i += 2
        lexCode(1)
        start = i
      } else {
        i++
      }
    }
    literal(text.slice(start, i))
  }
  const lexCode = (depth) => {
    while (i < n) {
      const c = text[i]
      if (c === '/' && text[i + 1] === '/') {
        const end = text.indexOf('\n', i)
        const j = end === -1 ? n : end
        literal(text.slice(i, j))
        i = j
      } else if (c === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2)
        const j = end === -1 ? n : end + 2
        literal(text.slice(i, j))
        i = j
      } else if (c === "'" || c === '"') {
        const j = readQuoted(c)
        const body = text.slice(i, j)
        if (SPECIFIER_BEFORE.test(code) && /^['"]\.{1,2}\//.test(body)) {
          flush()
          out.push({ kind: 'specifier', text: body })
        } else {
          literal(body)
        }
        i = j
      } else if (c === '`') {
        lexTemplate()
      } else if (c === '/' && REGEX_AFTER.test(code)) {
        let j = i + 1
        let inClass = false
        while (j < n && text[j] !== '\n') {
          if (text[j] === '\\') {
            j += 2
            continue
          }
          if (text[j] === '[') {
            inClass = true
          } else if (text[j] === ']') {
            inClass = false
          } else if (text[j] === '/' && !inClass) {
            break
          }
          j++
        }
        j++
        while (j < n && /[a-z]/.test(text[j])) {
          j++
        }
        literal(text.slice(i, j))
        i = j
      } else if (depth && c === '{') {
        depth++
        code += c
        i++
      } else if (depth && c === '}') {
        depth--
        if (depth === 0) {
          flush()
          i++
          // the closing brace belongs to the template text that follows
          out.push({ kind: 'literal', text: '}' })
          return
        }
        code += c
        i++
      } else {
        code += c
        i++
      }
    }
  }
  lexCode(0)
  flush()
  return out
}

const BINARY_EXTENSIONS =
  /\.(?:png|jpe?g|gif|webp|ico|icns|bmp|tiff?|pdf|zip|gz|tgz|bz2|xz|zst|7z|tar|jar|apk|aab|ipa|dmg|exe|dll|so|dylib|node|a|o|wasm|woff2?|ttf|otf|eot|mp3|mp4|m4a|wav|ogg|webm|mov|car|keystore|p12|der|bin|sqlite|db)$/i
/** UTF-8 text of a blob, or null for opaque content (binary extension, a NUL anywhere, invalid UTF-8). */
export function textOf(path, bytes) {
  if (BINARY_EXTENSIONS.test(path) || bytes.includes(0)) {
    return null
  }
  const text = bytes.toString('utf8')
  // Control bytes (ESC, BEL...) are text: sources and terminal recordings carry this product's OSC markers.
  if (!Buffer.from(text, 'utf8').equals(bytes)) {
    return null
  }
  return text
}

// A word on the reviewed incidental list is not the token. A one-segment lower-case incidental word (an
// English word that holds the token) is also exempt as the lexical segment of a longer identifier that
// holds the match [from, to), in any case form: camelCase, PascalCase, UPPER_SNAKE.
const SEGMENT = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g
export function incidentalWord(incidental, word, from, to) {
  if (incidental.has(word)) {
    return true
  }
  for (const s of word.matchAll(SEGMENT)) {
    if (s.index <= from && to <= s.index + s[0].length) {
      const segment = s[0].toLowerCase()
      return /^[a-z]+$/.test(segment) && incidental.has(segment)
    }
  }
  return false
}
