import {
  bindHostFor,
  defaultServerSettings,
  generateApiKey,
  isAuthorized,
  loadServerSettings,
  saveServerSettings,
} from '../services/tcp/serverSettings'

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
)

describe('generateApiKey', () => {
  it('is prefixed and long enough', () => {
    const key = generateApiKey()
    expect(key.startsWith('mlm_')).toBe(true)
    expect(key.length).toBeGreaterThan(20)
  })

  it('produces distinct keys', () => {
    const keys = new Set(Array.from({ length: 25 }, () => generateApiKey()))
    expect(keys.size).toBe(25)
  })
})

describe('bindHostFor', () => {
  it('maps loopback and lan modes', () => {
    expect(bindHostFor('loopback')).toBe('127.0.0.1')
    expect(bindHostFor('lan')).toBe('0.0.0.0')
  })
})

describe('isAuthorized', () => {
  const key = 'mlm_secret'

  it('opens up when no key is configured', () => {
    expect(isAuthorized({}, '')).toBe(true)
    expect(isAuthorized(undefined, '')).toBe(true)
  })

  it('accepts a bearer token', () => {
    expect(isAuthorized({ authorization: `Bearer ${key}` }, key)).toBe(true)
  })

  it('accepts the x-api-key header', () => {
    expect(isAuthorized({ 'x-api-key': key }, key)).toBe(true)
  })

  it('rejects a missing or wrong token', () => {
    expect(isAuthorized({}, key)).toBe(false)
    expect(isAuthorized({ authorization: 'Bearer wrong' }, key)).toBe(false)
    expect(isAuthorized({ authorization: key }, key)).toBe(false)
    expect(isAuthorized(undefined, key)).toBe(false)
  })

  it('is not fooled by prefixes or casing tricks', () => {
    expect(isAuthorized({ authorization: `Bearer ${key}x` }, key)).toBe(false)
    expect(isAuthorized({ authorization: `bearer ${key}` }, key)).toBe(true)
  })
})

describe('persistence', () => {
  it('mints and stores a key on first load', async () => {
    const settings = await loadServerSettings()
    expect(settings.apiKey.startsWith('mlm_')).toBe(true)
    expect(settings.bindMode).toBe('loopback')
  })

  it('round-trips bind mode', async () => {
    await saveServerSettings({ apiKey: 'mlm_abc', bindMode: 'lan' })
    const loaded = await loadServerSettings()
    expect(loaded).toEqual({ apiKey: 'mlm_abc', bindMode: 'lan' })
  })

  it('repairs corrupt storage', async () => {
    const AsyncStorage = require('@react-native-async-storage/async-storage')
    await AsyncStorage.setItem('@llm_server_settings', 'not json')
    const loaded = await loadServerSettings()
    expect(loaded.apiKey.startsWith('mlm_')).toBe(true)
    expect(loaded.bindMode).toBe('loopback')
  })

  it('defaults to a key plus loopback bind', () => {
    const settings = defaultServerSettings()
    expect(settings.bindMode).toBe('loopback')
    expect(settings.apiKey.length).toBeGreaterThan(10)
  })
})