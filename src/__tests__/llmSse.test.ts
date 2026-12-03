import { isDoneSentinel, normalizeNewlines, parseSseBlock, parseSseBuffer } from '../services/llm/sse'

describe('parseSseBlock', () => {
  it('extracts a data payload', () => {
    expect(parseSseBlock('data: {"a":1}')).toEqual({ event: undefined, data: '{"a":1}' })
  })

  it('ignores comments and unknown fields', () => {
    expect(parseSseBlock(': keep-alive\nid: 3\ndata: hello')).toEqual({
      event: undefined,
      data: 'hello',
    })
  })

  it('joins multiple data lines with a newline', () => {
    expect(parseSseBlock('data: line1\ndata: line2')).toEqual({
      event: undefined,
      data: 'line1\nline2',
    })
  })

  it('keeps the event name when present', () => {
    expect(parseSseBlock('event: done\ndata: {}')).toEqual({ event: 'done', data: '{}' })
  })

  it('strips exactly one leading space after the colon', () => {
    expect(parseSseBlock('data:  two spaces')).toEqual({ event: undefined, data: ' two spaces' })
  })

  it('returns null for empty blocks', () => {
    expect(parseSseBlock('')).toBeNull()
    expect(parseSseBlock('\n')).toBeNull()
    expect(parseSseBlock(': only a comment')).toBeNull()
  })
})

describe('parseSseBuffer', () => {
  it('returns only complete events and keeps the tail', () => {
    const { events, rest } = parseSseBuffer('data: one\n\ndata: two\n\ndata: thr')
    expect(events.map(e => e.data)).toEqual(['one', 'two'])
    expect(rest).toBe('data: thr')
  })

  it('handles CRLF framing', () => {
    const { events } = parseSseBuffer('data: a\r\n\r\ndata: b\r\n\r\n')
    expect(events.map(e => e.data)).toEqual(['a', 'b'])
  })

  it('parses nothing while the separator is missing', () => {
    expect(parseSseBuffer('data: partial')).toEqual({ events: [], rest: 'data: partial' })
  })

  it('skips empty blocks produced by keep-alives', () => {
    const { events } = parseSseBuffer(':ping\n\ndata: x\n\n')
    expect(events.map(e => e.data)).toEqual(['x'])
  })

  it('supports incremental feeding without losing payloads', () => {
    let buffer = ''
    const seen: string[] = []
    for (const chunk of ['data: {"i"', ':1}\n', '\ndata: {"i":2}\n\n']) {
      buffer += chunk
      const parsed = parseSseBuffer(buffer)
      seen.push(...parsed.events.map(e => e.data))
      buffer = parsed.rest
    }
    expect(seen).toEqual(['{"i":1}', '{"i":2}'])
    expect(buffer).toBe('')
  })
})

describe('normalizeNewlines', () => {
  it('normalises CRLF and bare CR', () => {
    expect(normalizeNewlines('a\r\nb\rc')).toBe('a\nb\nc')
  })
})

describe('isDoneSentinel', () => {
  it('detects the OpenAI sentinel', () => {
    expect(isDoneSentinel('[DONE]')).toBe(true)
    expect(isDoneSentinel(' [DONE] ')).toBe(true)
    expect(isDoneSentinel('{"a":1}')).toBe(false)
  })
})