/**
 * Built-in provider presets so the common OpenAI-compatible endpoints can be
 * added in one tap instead of typing a base URL from memory.
 *
 * Model ids are left empty on purpose: press "fetch models" in the provider
 * form, which asks the endpoint for its own catalogue.
 */

export interface ProviderPreset {
  id: string
  name: string
  baseUrl: string
  /** Extra hint shown under the name in the picker. */
  hint?: string
  /** True when the service typically needs no API key. */
  keyOptional?: boolean
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'intern',
    name: '书生 Intern',
    baseUrl: 'https://discovery-api.intern-ai.org.cn/v1',
    hint: 'intern-ai.org.cn',
  },
  {
    id: 'modelscope',
    name: '魔塔 ModelScope',
    baseUrl: 'https://api-inference.modelscope.cn/v1',
    hint: 'api-inference.modelscope.cn',
  },
  {
    id: 'amd',
    name: 'AMD Radeon',
    baseUrl: 'https://developer.amd.com.cn/radeon/v1',
    hint: 'developer.amd.com.cn',
  },
]

export function findPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find(preset => preset.id === id)
}

/** Fill a provider draft from a preset, keeping the generated id. */
export function applyPreset<T extends { name: string; baseUrl: string; models: string[] }>(
  draft: T,
  preset: ProviderPreset,
): T {
  return {
    ...draft,
    name: preset.name,
    baseUrl: preset.baseUrl,
    models: [],
  }
}