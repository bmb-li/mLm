import {
  createProviderId,
  loadProviders,
  loadSelection,
  maskApiKey,
  normalizeBaseUrl,
  providerCapabilities,
  providerEndpoint,
  removeProvider,
  resolveModel,
  saveProviders,
  saveSelection,
  upsertProvider,
  type RemoteProvider,
} from '../services/llm/providers'

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
)

const provider = (overrides: Partial<RemoteProvider> = {}): RemoteProvider => ({
  id: 'p1',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  models: ['deepseek-chat'],
  createdAt: 1,
  ...overrides,
})

describe('normalizeBaseUrl', () => {
  it('trims whitespace and trailing slashes', () => {
    expect(normalizeBaseUrl('  https://api.x.com/v1///  ')).toBe('https://api.x.com/v1')
    expect(normalizeBaseUrl('')).toBe('')
  })
})

describe('providerEndpoint', () => {
  it('appends the path to a base url', () => {
    expect(providerEndpoint('https://api.x.com/v1', 'chat/completions')).toBe(
      'https://api.x.com/v1/chat/completions',
    )
    expect(providerEndpoint('https://api.x.com/v1/', 'models')).toBe('https://api.x.com/v1/models')
  })

  it('accepts a pasted full completions url', () => {
    expect(providerEndpoint('https://api.x.com/v1/chat/completions', 'chat/completions')).toBe(
      'https://api.x.com/v1/chat/completions',
    )
    expect(providerEndpoint('https://api.x.com/v1/chat/completions', 'models')).toBe(
      'https://api.x.com/v1/models',
    )
  })

  it('returns an empty string without a base url', () => {
    expect(providerEndpoint('', 'models')).toBe('')
  })
})

describe('maskApiKey', () => {
  it('keeps the head and tail while hiding the middle', () => {
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-1••••cdef')
  })

  it('fully hides short keys', () => {
    expect(maskApiKey('abc')).toBe('••••')
    expect(maskApiKey('')).toBe('')
  })
})

describe('resolveModel', () => {
  it('prefers the pinned selection', () => {
    expect(resolveModel(provider(), { mode: 'remote', model: 'pinned' })).toBe('pinned')
  })

  it('falls back to the provider default then the first model', () => {
    expect(resolveModel(provider({ defaultModel: 'd' }), { mode: 'remote' })).toBe('d')
    expect(resolveModel(provider(), { mode: 'remote' })).toBe('deepseek-chat')
    expect(resolveModel(null, { mode: 'remote' })).toBe('default')
  })
})

describe('providerCapabilities', () => {
  it('defaults to tools and streaming on', () => {
    const caps = providerCapabilities(provider())
    expect(caps.tools).toBe(true)
    expect(caps.streaming).toBe(true)
    expect(caps.vision).toBe(false)
  })

  it('lets a provider override a capability', () => {
    expect(providerCapabilities(provider({ capabilities: { vision: true } })).vision).toBe(true)
  })
})

describe('list helpers', () => {
  it('inserts and replaces by id', () => {
    const first = provider()
    const list = upsertProvider([], first)
    expect(list).toHaveLength(1)

    const renamed = provider({ name: 'Renamed' })
    const next = upsertProvider(list, renamed)
    expect(next).toHaveLength(1)
    expect(next[0].name).toBe('Renamed')
  })

  it('removes by id', () => {
    expect(removeProvider([provider(), provider({ id: 'p2' })], 'p1')).toHaveLength(1)
  })

  it('generates unique ids', () => {
    const ids = new Set(Array.from({ length: 20 }, () => createProviderId()))
    expect(ids.size).toBe(20)
  })
})

describe('persistence', () => {
  it('round-trips providers and selection', async () => {
    await saveProviders([provider()])
    await saveSelection({ mode: 'remote', providerId: 'p1', model: 'deepseek-chat' })

    const providers = await loadProviders()
    expect(providers).toHaveLength(1)
    expect(providers[0].name).toBe('DeepSeek')

    const selection = await loadSelection()
    expect(selection).toEqual({ mode: 'remote', providerId: 'p1', model: 'deepseek-chat' })
  })

  it('defaults to local when nothing is stored', async () => {
    await saveProviders([])
    await saveSelection({ mode: 'weird' as any })
    const selection = await loadSelection()
    expect(selection.mode).toBe('local')
  })

  it('ignores corrupt payloads', async () => {
    await saveProviders([])
    const AsyncStorage = require('@react-native-async-storage/async-storage')
    await AsyncStorage.setItem('@llm_providers', 'not json')
    expect(await loadProviders()).toEqual([])
  })
})