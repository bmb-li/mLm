import { PROVIDER_PRESETS, applyPreset, findPreset } from '../services/llm/presets'

describe('PROVIDER_PRESETS', () => {
  it('ships the requested endpoints', () => {
    const urls = PROVIDER_PRESETS.map(p => p.baseUrl)
    expect(urls).toContain('https://discovery-api.intern-ai.org.cn/v1')
    expect(urls).toContain('https://api-inference.modelscope.cn/v1')
    expect(urls).toContain('https://developer.amd.com.cn/radeon/v1')
  })

  it('uses unique ids and non-empty names', () => {
    const ids = new Set(PROVIDER_PRESETS.map(p => p.id))
    expect(ids.size).toBe(PROVIDER_PRESETS.length)
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.name.length).toBeGreaterThan(0)
      expect(preset.baseUrl.startsWith('https://')).toBe(true)
      expect(preset.baseUrl.endsWith('/')).toBe(false)
    }
  })
})

describe('findPreset', () => {
  it('looks a preset up by id', () => {
    expect(findPreset('modelscope')?.name).toContain('ModelScope')
    expect(findPreset('nope')).toBeUndefined()
  })
})

describe('applyPreset', () => {
  it('fills name and base url while keeping the draft id', () => {
    const draft = { id: 'prov_1', name: '', baseUrl: '', models: ['stale'], apiKey: 'k' }
    const filled = applyPreset(draft, findPreset('intern')!)
    expect(filled.id).toBe('prov_1')
    expect(filled.name).toBe('书生 Intern')
    expect(filled.baseUrl).toBe('https://discovery-api.intern-ai.org.cn/v1')
    expect(filled.models).toEqual([])
    expect(filled.apiKey).toBe('k')
  })
})