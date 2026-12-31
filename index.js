/**
 * 富内容呈现框架 Host 半边。
 *
 * 提供：
 *  - 一段简短的会话区富内容说明（模型据此书写围栏块）；
 *  - web_image_search 工具：联网搜索图片并返回可直接贴入对话的 URL；
 *  - /dsh-rich-content/health 健康路由，供安装与调试时探测。
 * 围栏本身的渲染全部在 client.js（conversation.chat.markdown.fence）。
 */
export const inject = ['systemPrompt']

export const PLUGIN_NAME = '@local/dsh-rich-content'
export const PLUGIN_VERSION = '0.2.2'
export const FENCE_LANGS = ['pills', 'ptable', 'otable', 'hero', 'callout', 'knowledge', 'svg', 'img', 'gallery']

export const GUIDE = [
  '## 富内容呈现（dsh-rich-content）',
  '按内容结构主动选用；原生 Markdown 已足够时不要用围栏。默认克制用色，彩色只标注分类、状态或重点。',
  '**原生内嵌**：正文直接写 GFM 表格、**加粗**、### 加大、~~减淡~~、*减小*、## 加粗&加大、# 加粗&更大；不要给普通表格套卡片。',
  '- ```pills：小号注释/标签，明显小于正文。一行一个 `[blue] 文本` 或 JSON [{"text":"…","tone":"green"}]。8 色：blue/cyan/green/amber/red/purple/pink/gray；不要用药丸拼表格。',
  '- ```ptable / ```otable：兼容入口，只渲染普通无框表格；新回答优先原生 GFM。',
  '- ```hero：{"eyebrow":"…","title":"…","subtitle":"可选","points":[{"text":"…","tone":"blue"}]}（开场结论，大标题+重点）。',
  '- ```callout：{"tone":"amber","title":"…","body":"…","bullets":["…"]}（提醒、易错点、直觉）。',
  '- ```knowledge：{"title":"…","cards":[{"title":"…","subtitle":"可选","tone":"blue","body":"…","sections":[{"title":"…","body":"…","bullets":["…"],"formula":"…"}],"pills":["…"],"footer":"…"}]}（多彩知识卡）。',
  '- ```svg：直接写带 viewBox 的完整 SVG，或 JSON {"svg":"<svg …>","title":"…","caption":"…","pills":[{"text":"…","tone":"blue"}]}；浅底深字、明确色块，禁止 script/foreignObject/外链事件。用于示意图、坐标图、流程图。',
  '- ```img：{"url":"https://…","alt":"…","caption":"…","source":"https://…"}；```gallery：{"title":"…","images":[{"url":"…","caption":"…"}]}。只放真实 http(s) 图并注明来源。',
  '- LaTeX：正文、表格及各卡片文字均支持 $...$ / $$...$$；写进 JSON 时反斜杠双写。',
  '配图：概念直观化、实物装置、地图、人物/历史图、流程示意等需要时，主动调用 web_image_search 取真实 URL 后用 Markdown 图片或 ```img/```gallery 展示并注明来源；没有合适的就改用 ```svg，不编造 URL。',
].join('\n')

function sendJson(res, status, value) {
  if (!res || res.writableEnded) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function fromCodePoint(n, raw) {
  try {
    if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return raw
    return String.fromCodePoint(n)
  } catch (e) {
    return raw
  }
}
/** 解码 HTML 实体（命名实体 + 十进制/十六进制数字实体），用于解析 Bing 返回的 m 属性与标题。 */
export function decodeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, (raw, hex) => fromCodePoint(parseInt(hex, 16), raw))
    .replace(/&#(\d+);/g, (raw, dec) => fromCodePoint(Number(dec), raw))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name) => NAMED_ENTITIES[name.toLowerCase()])
}

function cleanText(s) {
  return decodeHtml(String(s == null ? '' : s))
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 归一化图片 URL：去掉 JSON/HTML 转义，修正协议相对地址，只接受 http/https。 */
export function cleanUrl(u) {
  let s = String(u == null ? '' : u).trim()
  s = s.replace(/\\\//g, '/').replace(/\\u002f/gi, '/').replace(/\\u0026/gi, '&')
  s = decodeHtml(s)
  s = s.replace(/^\/\//, 'https://')
  return s.trim()
}

export function isHttp(u) {
  return /^https?:\/\//i.test(String(u || ''))
}

function normalizeCount(count, max) {
  const n = Number(count)
  if (!Number.isFinite(n)) return Math.min(6, max)
  return Math.max(1, Math.min(max, Math.floor(n)))
}

/**
 * 从 Bing 图片异步接口的 HTML 中提取图片。
 * 首选解析每个结果的 m 属性（HTML 实体解码后是 JSON）；若页面结构变化，
 * 退回在解码后的 HTML 中按 "murl" / "turl" / "t" / "purl" 键取值。
 * 纯函数，便于离线测试。
 */
export function parseBingHtml(html, count = 6) {
  const limit = normalizeCount(count, 35)
  const raw = String(html || '')
  const out = []
  const seen = new Set()

  const pushObj = (obj) => {
    if (!obj || typeof obj !== 'object' || out.length >= limit) return false
    const url = cleanUrl(obj.murl || obj.url)
    if (!isHttp(url) || seen.has(url)) return false
    seen.add(url)
    const thumb = cleanUrl(obj.turl || obj.thumbnail)
    const source = cleanUrl(obj.purl || obj.source)
    out.push({
      url,
      thumbnail: isHttp(thumb) ? thumb : '',
      title: cleanText(obj.t || obj.title || ''),
      source: isHttp(source) ? source : '',
    })
    return true
  }

  // 1) 现行结构：<a class="iusc" m="{&quot;purl&quot;:...,&quot;murl&quot;:...}">
  const attrRe = /\bm="([^"]*)"/g
  let m
  while ((m = attrRe.exec(raw)) && out.length < limit) {
    const attr = m[1]
    if (!attr || attr.indexOf('murl') === -1) continue
    try {
      pushObj(JSON.parse(decodeHtml(attr)))
    } catch (e) {
      // 单条 m 属性损坏时跳过，下面统一走正则兜底
    }
  }

  // 2) 兜底：解码整页后按 murl 定位。优先匹配包含 murl 的扁平 JSON 对象，
  //    避免邻近结果的 purl/t 串到当前条目；对象被截断时再退回邻近片段取值。
  if (out.length < limit) {
    const decoded = decodeHtml(raw)
    const field = (chunk, name) => {
      const fm = new RegExp('"' + name + '"\\s*:\\s*"(.*?)"').exec(chunk)
      return fm ? fm[1] : ''
    }
    const objRe = /\{[^{}]*"murl"\s*:\s*"[^"]*"[^{}]*\}/g
    let om
    while ((om = objRe.exec(decoded)) && out.length < limit) {
      const chunk = om[0]
      let obj = null
      try { obj = JSON.parse(chunk) } catch (e) {}
      if (obj) {
        pushObj(obj)
      } else {
        pushObj({
          murl: field(chunk, 'murl'),
          turl: field(chunk, 'turl'),
          t: field(chunk, 't'),
          purl: field(chunk, 'purl'),
        })
      }
    }
    if (out.length < limit) {
      const re = /"murl"\s*:\s*"(.*?)"/g
      while ((m = re.exec(decoded)) && out.length < limit) {
        const around = decoded.slice(Math.max(0, m.index - 700), m.index + 1200)
        pushObj({
          murl: m[1],
          turl: field(around, 'turl'),
          t: field(around, 't'),
          purl: field(around, 'purl'),
        })
      }
    }
  }

  return out.slice(0, limit)
}

function userAgent() {
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'
}

export async function searchBing(q, count = 6, fetchImpl = fetch) {
  const limit = normalizeCount(count, 35)
  const url = 'https://www.bing.com/images/async?q=' + encodeURIComponent(q) + '&first=0&count=' + limit + '&adlt=strict&mkt=zh-CN'
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(12000),
    headers: {
      'user-agent': userAgent(),
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.7',
      accept: 'text/html,application/xhtml+xml',
    },
  })
  if (!res.ok) throw new Error('bing status ' + res.status)
  const html = await res.text()
  return parseBingHtml(html, limit)
}

export async function searchCommons(q, count = 6, fetchImpl = fetch) {
  const limit = normalizeCount(count, 20)
  const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=' + limit + '&gsrsearch=' + encodeURIComponent(q) + '&prop=imageinfo&iiprop=url&iiurlwidth=1200'
  const res = await fetchImpl(api, {
    signal: AbortSignal.timeout(12000),
    headers: { 'user-agent': 'dsh-rich-content/0.2.2 (image search fallback)' },
  })
  if (!res.ok) throw new Error('commons status ' + res.status)
  const data = await res.json()
  const pages = data && data.query && data.query.pages ? Object.values(data.query.pages) : []
  pages.sort((a, b) => (a && a.index ? a.index : 0) - (b && b.index ? b.index : 0))
  return pages.map((p) => {
    const info = (p && p.imageinfo && p.imageinfo[0]) || {}
    return {
      url: info.thumburl || info.url || '',
      thumbnail: info.thumburl || '',
      title: String((p && p.title) || '').replace(/^File:/i, ''),
      source: info.descriptionurl || '',
    }
  }).filter((x) => isHttp(x.url)).slice(0, limit)
}

/** 先 Bing，无结果或出错时回退 Wikimedia Commons。 */
export async function searchImages(q, count = 6, fetchImpl = fetch) {
  const limit = normalizeCount(count, 12)
  let images = []
  const errors = []
  try {
    images = await searchBing(q, limit, fetchImpl)
  } catch (e) {
    errors.push('bing: ' + (e && e.message ? e.message : e))
  }
  let engine = images.length ? 'bing' : ''
  if (!images.length) {
    try {
      images = await searchCommons(q, limit, fetchImpl)
      if (images.length) engine = 'wikimedia'
    } catch (e) {
      errors.push('commons: ' + (e && e.message ? e.message : e))
    }
  }
  if (!images.length) {
    throw new Error('图片搜索没有结果（' + (errors.join('；') || '无匹配') + '），请换关键词或改用 web_search 找图')
  }
  return { images: images.slice(0, limit), engine }
}

export function apply(ctx) {
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'rich-content:guide', order: 5200, text: GUIDE }),
    'rich-content: guide',
  )

  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(
      () =>
        toolCtx.tools.register({
          name: 'web_image_search',
          description:
            '联网搜索图片，返回可直接用于 Markdown 图片或 ```img/```gallery 围栏的图片 URL、缩略图、标题与来源页。按需主动调用，无需用户明确要求：教学示意图、实物/装置、历史照片、地图、图表、概念可视化等场景都适合；优先选来源可靠、能正常访问的图。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '搜索关键词，中文或英文均可' },
              count: { type: 'integer', description: '返回数量，1-12，默认 6' },
            },
            required: ['query'],
            additionalProperties: false,
          },
          output: {
            schema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                engine: { type: 'string', description: '实际命中的图源：bing 或 wikimedia' },
                images: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      url: { type: 'string' },
                      thumbnail: { type: 'string' },
                      title: { type: 'string' },
                      source: { type: 'string' },
                    },
                    required: ['url'],
                  },
                },
              },
              required: ['query', 'images'],
            },
            render(_args, value) {
              const list = Array.isArray(value && value.images) ? value.images : []
              const lines = list.map((im, i) => {
                return (i + 1) + '. ' + (im.title || '图片') + '\n   url: ' + im.url + (im.source ? '\n   source: ' + im.source : '')
              })
              return [{ type: 'text', text: '搜索「' + value.query + '」得到 ' + list.length + ' 张图：\n' + (lines.join('\n') || '（没有结果，换个关键词试试）') }]
            },
          },
          async execute(args) {
            const q = String((args && args.query) || '').trim()
            if (!q) throw new Error('query 不能为空')
            const count = normalizeCount(args && args.count, 12)
            const found = await searchImages(q, count)
            return { query: q, images: found.images, engine: found.engine }
          },
        }),
      'rich-content: web_image_search',
    )
  })

  // 供浏览器端探测与调试的健康路由（不依赖可选参数）。
  ctx.inject(['webServer'], (scope) => {
    scope.effect(
      () => scope.webServer.register({
        kind: 'exact',
        path: '/dsh-rich-content/health',
        handler: (_req, res) => sendJson(res, 200, {
          ok: true,
          name: PLUGIN_NAME,
          version: PLUGIN_VERSION,
          tool: 'web_image_search',
          fences: FENCE_LANGS,
        }),
      }),
      'rich-content: health route',
    )
  })
}
