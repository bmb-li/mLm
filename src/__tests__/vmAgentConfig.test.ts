import {
  AGENT_BINARY,
  buildAgentStartCommand,
  buildGatewayStartCommand,
  buildHealthCheckCommand,
  buildPaircodeCommand,
  buildSelfCheckCommand,
  buildZeroclawConfig,
  mergeZeroclawConfig,
  tomlString,
} from '../services/vm/agentConfig'

describe('tomlString', () => {
  it('escapes quotes and backslashes', () => {
    expect(tomlString('a"b\\c')).toBe('"a\\"b\\\\c"')
  })
})

describe('buildZeroclawConfig', () => {
  const config = buildZeroclawConfig({
    endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
    apiKey: 'mlm_abc',
    model: 'Qwen3-4B',
  })

  it('writes the gateway section with a loopback bind', () => {
    expect(config).toContain('[gateway]')
    expect(config).toContain('host = "127.0.0.1"')
    expect(config).toContain('port = 42617')
    expect(config).toContain('require_pairing = true')
  })

  it('points a custom provider at mLm itself', () => {
    expect(config).toContain('[providers.models.custom.mlm]')
    expect(config).toContain('kind = "openai-compatible"')
    expect(config).toContain('uri = "http://127.0.0.1:8889/v1/chat/completions"')
    expect(config).toContain('model = "Qwen3-4B"')
    expect(config).toContain('api_key = "mlm_abc"')
  })

  it('binds the default agent to that provider', () => {
    expect(config).toContain('[agents.main]')
    expect(config).toContain('model_provider = "custom.mlm"')
    expect(config).toContain('enabled = true')
  })

  it('omits the api key when auth is disabled', () => {
    const open = buildZeroclawConfig({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
    })
    expect(open).not.toContain('api_key')
  })

  it('honours a custom agent name and port', () => {
    const custom = buildZeroclawConfig({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
      agentName: 'worker',
      port: 5000,
    })
    expect(custom).toContain('[agents.worker]')
    expect(custom).toContain('port = 5000')
  })
})

describe('buildAgentStartCommand', () => {
  it('runs the ACP server over stdio (no port, no pairing)', () => {
    const command = buildAgentStartCommand({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
    })
    expect(command).toBe(`${AGENT_BINARY} acp`)
  })

  it('accepts a custom binary', () => {
    const command = buildAgentStartCommand({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
      binary: '/opt/zc',
    })
    expect(command).toBe('/opt/zc acp')
  })

  it('still exposes the gateway transport for debugging', () => {
    const command = buildGatewayStartCommand({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
      port: 1234,
    })
    expect(command).toBe(`${AGENT_BINARY} gateway start --port 1234`)
  })

  it('never leaks the api key into the command line', () => {
    const command = buildAgentStartCommand({
      endpointUrl: 'http://127.0.0.1:8889/v1/chat/completions',
      model: 'm',
    })
    expect(command).not.toContain('mlm_')
  })
})

describe('self check and health commands', () => {
  it('checks uname, uid, bash and apt', () => {
    const command = buildSelfCheckCommand()
    expect(command).toContain('uname -a')
    expect(command).toContain('id -u')
    expect(command).toContain('command -v apt-get')
  })

  it('reads the gateway pairing code', () => {
    expect(buildPaircodeCommand()).toBe(`${AGENT_BINARY} gateway get-paircode --port 42617`)
  })

  it('probes the gateway health endpoint', () => {
    expect(buildHealthCheckCommand()).toContain('http://127.0.0.1:42617/health')
    expect(buildHealthCheckCommand(9999)).toContain('http://127.0.0.1:9999/health')
  })
})
describe('mergeZeroclawConfig', () => {
  const block = '[providers.models.custom.mlm]\nuri = "x"\n'

  it('returns the block when there is no existing config', () => {
    expect(mergeZeroclawConfig(null, block)).toBe(block)
    expect(mergeZeroclawConfig('', block)).toBe(block)
  })

  it('appends to an unrelated config', () => {
    const merged = mergeZeroclawConfig('[gateway]\nport = 1\n', block)
    expect(merged).toContain('[gateway]')
    expect(merged).toContain('[providers.models.custom.mlm]')
  })

  it('does not duplicate an existing mlm block', () => {
    const once = mergeZeroclawConfig('', block)
    expect(mergeZeroclawConfig(once, block)).toBe(once)
  })
})
