import {
  OpenAIStreamAccumulator,
  resultFromCompletion,
  toOpenAiBody,
} from '../services/llm/openaiStream'

const chunk = (delta: any, extra: Record<string, any> = {}) => ({
  choices: [{ index: 0, delta, ...extra }],
})

describe('OpenAIStreamAccumulator', () => {
  it('accumulates content deltas and surfaces them', () => {
    const acc = new OpenAIStreamAccumulator()
    expect(acc.push(chunk({ content: 'Hel' }))).toEqual({ content: 'Hel', token: 'Hel' })
    expect(acc.push(chunk({ content: 'lo' }))).toEqual({ content: 'Hello', token: 'lo' })

    const result = acc.finish()
    expect(result.text).toBe('Hello')
    expect(result.content).toBe('Hello')
  })

  it('accepts reasoning under both field names', () => {
    const acc = new OpenAIStreamAccumulator()
    acc.push(chunk({ reasoning_content: 'think ' }))
    acc.push(chunk({ reasoning: 'more' }))
    expect(acc.finish().reasoning_content).toBe('think more')
  })

  it('accumulates fragmented tool calls by index', () => {
    const acc = new OpenAIStreamAccumulator()
    acc.push(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] }))
    acc.push(chunk({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] }))
    acc.push(chunk({ tool_calls: [{ index: 1, id: 'call_2', function: { name: 'list_files', arguments: '{}' } }] }))

    const result = acc.finish()
    expect(result.tool_calls).toEqual([
      { id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
      { id: 'call_2', type: 'function', function: { name: 'list_files', arguments: '{}' } },
    ])
  })

  it('captures usage and finish_reason', () => {
    const acc = new OpenAIStreamAccumulator()
    acc.push({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })
    acc.push(chunk({ content: 'ok' }, { finish_reason: 'stop' }))

    const result = acc.finish()
    expect(result.usage).toEqual({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 })
    expect(result.finish_reason).toBe('stop')
  })

  it('honours interruption when stopped', () => {
    const acc = new OpenAIStreamAccumulator()
    acc.push(chunk({ content: 'partial' }))
    expect(acc.finish({ interrupted: true }).interrupted).toBe(true)
  })

  it('ignores malformed payloads', () => {
    const acc = new OpenAIStreamAccumulator()
    expect(acc.push(null)).toEqual({})
    expect(acc.push({})).toEqual({})
    expect(acc.push({ choices: [] })).toEqual({})
    expect(acc.finish().text).toBe('')
  })

  it('handles legacy `text` choices', () => {
    const acc = new OpenAIStreamAccumulator()
    acc.push({ choices: [{ text: 'legacy' }] })
    expect(acc.finish().text).toBe('legacy')
  })
})

describe('resultFromCompletion', () => {
  it('maps a standard OpenAI response', () => {
    const result = resultFromCompletion({
      choices: [{ message: { content: 'hi', reasoning_content: 'why' }, finish_reason: 'stop' }],
      usage: { total_tokens: 5 },
    })
    expect(result.text).toBe('hi')
    expect(result.reasoning_content).toBe('why')
    expect(result.finish_reason).toBe('stop')
    expect(result.usage).toEqual({ total_tokens: 5 })
    expect(result.tool_calls).toBeUndefined()
  })

  it('stringifies object tool arguments', () => {
    const result = resultFromCompletion({
      choices: [{ message: { content: '', tool_calls: [{ id: 'c1', function: { name: 'f', arguments: { a: 1 } } }] } }],
    })
    expect(result.tool_calls?.[0].function.arguments).toBe('{"a":1}')
  })
})

describe('toOpenAiBody', () => {
  it('maps llama.rn options onto the OpenAI body', () => {
    const body = toOpenAiBody(
      {
        messages: [{ role: 'user', content: 'hi' }],
        n_predict: 128,
        temperature: 0.3,
        top_k: 40,
        repeat_penalty: 1.1,
        stop: ['</s>'],
        reason_format: 'auto',
        reasoning_format: 'auto',
      },
      { model: 'm', stream: true },
    )
    expect(body).toEqual({
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 128,
      temperature: 0.3,
      frequency_penalty: 1.1,
      stop: ['</s>'],
    })
    // llama-only knobs must never leak to a remote provider
    expect(body.top_k).toBeUndefined()
    expect(body.reasoning_format).toBeUndefined()
  })

  it('prefers max_tokens over n_predict', () => {
    const body = toOpenAiBody({ messages: [], n_predict: 8, max_tokens: 64 }, { model: 'm', stream: false })
    expect(body.max_tokens).toBe(64)
    expect(body.stream_options).toBeUndefined()
  })
})