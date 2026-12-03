/**
 * Minimal Server-Sent Events parser.
 *
 * React Native's `fetch` cannot stream a response body, so remote providers
 * are driven through an XMLHttpRequest whose `responseText` grows while the
 * request is in flight. This module turns the growing text into discrete SSE
 * events without caring about how it was fetched, which keeps it unit
 * testable and free of platform dependencies.
 */

export interface SseEvent {
  /** `event:` field, when present (OpenAI leaves it out). */
  event?: string
  /** Concatenated `data:` lines. */
  data: string
}

export interface SseParseResult {
  events: SseEvent[]
  /** Unconsumed tail to feed back into the next parse call. */
  rest: string
}

/** Normalise CRLF/CR to LF so block splitting is uniform. */
export function normalizeNewlines(input: string): string {
  return input.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * Parse every complete event in `buffer`, returning the incomplete tail.
 *
 * Events are separated by a blank line. Comment lines (`: ping`) and unknown
 * fields (`id:`, `retry:`) are ignored, matching the SSE spec closely enough
 * for chat-completions streaming.
 */
export function parseSseBuffer(rawBuffer: string): SseParseResult {
  const buffer = normalizeNewlines(rawBuffer)
  const events: SseEvent[] = []
  let cursor = 0

  while (true) {
    const separator = buffer.indexOf('\n\n', cursor)
    if (separator === -1) break
    const block = buffer.slice(cursor, separator)
    cursor = separator + 2
    const event = parseSseBlock(block)
    if (event) events.push(event)
  }

  return { events, rest: buffer.slice(cursor) }
}

export function parseSseBlock(block: string): SseEvent | null {
  if (!block.trim()) return null

  let eventName: string | undefined
  const dataLines: string[] = []

  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const field = line.slice(0, colon)
    // Per spec a single leading space after the colon is stripped.
    const value = line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') eventName = value
    else if (field === 'data') dataLines.push(value)
  }

  if (dataLines.length === 0) return null
  return { event: eventName, data: dataLines.join('\n') }
}

/** True when the payload is the OpenAI end-of-stream sentinel. */
export function isDoneSentinel(data: string): boolean {
  return data.trim() === '[DONE]'
}