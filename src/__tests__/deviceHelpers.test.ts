import { normalizeBrowserUrl } from '../services/display/browserUrl'
import {
  clearBrowserRequest,
  clearCanvasHistory,
  getBrowserRequest,
  getCanvasHistory,
  openBrowserUrl,
  pushCanvasCommand,
  subscribeBrowser,
  subscribeCanvas,
  takePendingBrowserRequest,
} from '../services/display/displayBus'
import {
  generateDeviceToken,
  isDeviceAuthorized,
  parseDeviceRequestBody,
  toBrowserUrl,
  toCanvasCommand,
} from '../services/device/deviceProtocol'

describe('normalizeBrowserUrl', () => {
  it('keeps explicit schemes', () => {
    expect(normalizeBrowserUrl('https://example.com')).toBe('https://example.com')
    expect(normalizeBrowserUrl('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeBrowserUrl('about:blank')).toBe('about:blank')
  })

  it('uses http for loopback / private IP services', () => {
    expect(normalizeBrowserUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeBrowserUrl('127.0.0.1:8080/app')).toBe('http://127.0.0.1:8080/app')
    expect(normalizeBrowserUrl('192.168.1.5:5173')).toBe('http://192.168.1.5:5173')
  })

  it('defaults domains to https and turns phrases into a search', () => {
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com')
    expect(normalizeBrowserUrl('android webview')).toBe(
      'https://www.google.com/search?q=android%20webview',
    )
    expect(normalizeBrowserUrl('   ')).toBe('')
  })
})

describe('deviceProtocol', () => {
  it('tokens are prefixed and unique', () => {
    const a = generateDeviceToken()
    const b = generateDeviceToken()
    expect(a.startsWith('dev_')).toBe(true)
    expect(a).not.toBe(b)
  })

  it('authorizes via X-Mlm-Token or Bearer', () => {
    expect(isDeviceAuthorized({ 'x-mlm-token': 'abc' }, 'abc')).toBe(true)
    expect(isDeviceAuthorized({ authorization: 'Bearer abc' }, 'abc')).toBe(true)
    expect(isDeviceAuthorized({ authorization: 'Bearer wrong' }, 'abc')).toBe(false)
    expect(isDeviceAuthorized({}, 'abc')).toBe(false)
    expect(isDeviceAuthorized({ 'x-mlm-token': '' }, '')).toBe(false)
  })

  it('parses command bodies', () => {
    expect(parseDeviceRequestBody('{"command":"battery.status"}')).toEqual({
      request: { command: 'battery.status', args: {} },
    })
    expect(parseDeviceRequestBody('{"command":"haptic.vibrate","args":{"ms":50}}')).toEqual({
      request: { command: 'haptic.vibrate', args: { ms: 50 } },
    })
    expect(parseDeviceRequestBody('not json').error).toBeTruthy()
    expect(parseDeviceRequestBody('{}').error).toBeTruthy()
  })

  it('maps canvas commands to CanvasCommand', () => {
    expect(toCanvasCommand('canvas.clear', {})).toEqual({ op: 'clear' })
    expect(toCanvasCommand('canvas.draw', { type: 'rect', x: 1, y: 2, w: 3, h: 4 })).toEqual({
      op: 'rect',
      type: 'rect',
      x: 1,
      y: 2,
      w: 3,
      h: 4,
    })
    expect(toCanvasCommand('canvas.draw', { op: 'text', text: 'hi' })).toMatchObject({
      op: 'text',
      text: 'hi',
    })
    expect(toCanvasCommand('canvas.draw', { x: 1 })).toBeNull()
    expect(toCanvasCommand('canvas.html', { html: '<h1>hi</h1>' })).toEqual({
      op: 'html',
      html: '<h1>hi</h1>',
    })
    expect(toCanvasCommand('battery.status', {})).toBeNull()
  })

  it('reads browser.open url from several arg spellings', () => {
    expect(toBrowserUrl({ url: 'http://localhost:3000' })).toBe('http://localhost:3000')
    expect(toBrowserUrl({ value: ' example.com ' })).toBe('example.com')
    expect(toBrowserUrl({})).toBe('')
  })
})

describe('displayBus', () => {
  beforeEach(() => {
    clearCanvasHistory()
    clearBrowserRequest()
  })

  it('records canvas history and notifies subscribers', () => {
    const seen: any[] = []
    const unsubscribe = subscribeCanvas(cmd => seen.push(cmd))
    pushCanvasCommand({ op: 'clear' })
    pushCanvasCommand({ op: 'text', x: 1, y: 2, text: 'hi' })
    expect(getCanvasHistory()).toHaveLength(2)
    expect(seen).toEqual([
      { op: 'clear' },
      { op: 'text', x: 1, y: 2, text: 'hi' },
    ])
    unsubscribe()
    pushCanvasCommand({ op: 'clear' })
    expect(seen).toHaveLength(2)
    expect(getCanvasHistory()).toHaveLength(3)
  })

  it('ignores malformed canvas commands and caps history', () => {
    pushCanvasCommand(null as any)
    pushCanvasCommand({ op: '' } as any)
    expect(getCanvasHistory()).toHaveLength(0)
    for (let i = 0; i < 420; i++) pushCanvasCommand({ op: 'clear' })
    expect(getCanvasHistory()).toHaveLength(300)
  })

  it('keeps one pending browser request until taken', () => {
    const seen: string[] = []
    const unsubscribe = subscribeBrowser(url => seen.push(url))
    openBrowserUrl('http://localhost:3000')
    expect(seen).toEqual(['http://localhost:3000'])
    expect(getBrowserRequest()?.url).toBe('http://localhost:3000')
    expect(takePendingBrowserRequest()?.url).toBe('http://localhost:3000')
    expect(getBrowserRequest()).toBeNull()
    expect(takePendingBrowserRequest()).toBeNull()
    unsubscribe()
  })
})
