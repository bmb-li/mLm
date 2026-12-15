/**
 * 把地址栏/智能体给的字符串整理成 WebView 能直接加载的 URL。
 *
 * - 已有 scheme（http/https/about/data/file）就原样保留
 * - localhost / 127.0.0.1 / IP / 192.168.x.x:port 这类本地服务用 http
 * - 其它看起来像域名的补 https://
 */
export function normalizeBrowserUrl(input: string): string {
  const value = (input || '').trim()
  if (!value) return ''
  if (/^(https?|about|data|file):/i.test(value)) return value
  const hostPort = value.split('/')[0]
  if (
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i.test(
      hostPort,
    ) ||
    /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(hostPort)
  ) {
    return `http://${value}`
  }
  // 没有空格且像域名/带端口的主机名 → 默认 https
  if (!/\s/.test(value)) return `https://${value}`
  return `https://www.google.com/search?q=${encodeURIComponent(value)}`
}
