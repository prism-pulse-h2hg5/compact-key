import type { Hook, Register, SessionContextUsage } from 'claude-code'

const HINT_AT = 70
const AUTO_AT = 85
// When to try after the session turns idle, then again after each refusal:
// for a moment after `idle` the turn that just ended is still closing, and
// the engine refuses to compact until it has.
const TRY_AT_MS = [2000, 5000, 15000, 45000]

const PRESS_DESC =
  '压缩键（只给主对话用）。按下后，等你这一轮回复说完、对话空闲下来，插件就会立刻压缩（/compact）主对话。什么时候按由你自己判断：一件事做完、要换话题、或者上下文已经很长（可以先用 meter 看用了多少）的时候。不要在一件事做到一半、还需要前面细节的时候按。keep 里写清这次总结要特别保留的东西（比如用户说过的重要的话、定下的事、没做完的事、接下来要做什么）。按完照常把这一轮的话说完。'
const METER_DESC =
  '看看主对话的记忆（上下文）现在用了多少：返回已用百分比和 token 数，用来判断要不要按压缩键（press）。'

const wan = (n: number) => (n / 10000).toFixed(1)

type Api = Parameters<Hook<'session.state'>>[0]

type Reading = { percent: number; tokens?: number; window: number; line?: number; share: number }

// How full the main conversation is. `share` is how far it has gone toward the
// engine's own auto-compaction line when that is on (on a 1M window the line
// sits far below the window, so the window's percent would never get there);
// with no line known, it is the window's percent.
const measure = (c: SessionContextUsage): Reading | undefined => {
  if (c.percent === undefined) return undefined
  const b = c.breakdown
  const line = b?.isAutoCompactEnabled && b.autoCompactThreshold ? b.autoCompactThreshold : undefined
  const share = line && c.tokens !== undefined ? Math.round((c.tokens / line) * 100) : c.percent
  return { percent: c.percent, tokens: c.tokens, window: c.window, line, share }
}

// What the module keeps between hooks. Its timer outlives the hook that set it.
type Gate = {
  pending?: { keep: string }
  hinted: boolean
  compacting: boolean
  // After a compaction refused at every try, or vetoed, the automatic one
  // rests until some compaction succeeds, so a broken state never loops.
  gaveUp: boolean
  timer?: { cancel: () => void }
  // Why the engine last refused a compaction, for meter to report.
  lastRefusal?: string
  // A headless (SDK) session, as in the cloud, refuses $.session.compact:
  // there compaction runs as a /compact command, so the plugin runs one.
  // Known at session.start; a refusal that names it also switches.
  headless: boolean
}

const HEADLESS = /headless/i

function reset(g: Gate) {
  g.pending = undefined
  g.hinted = false
  g.gaveUp = false
}

function stop(g: Gate) {
  g.timer?.cancel()
  g.timer = undefined
}

// Schedules try number `round`; false once the tries are used up.
function schedule($: Api, g: Gate, round: number): boolean {
  stop(g)
  const ms = TRY_AT_MS[round]
  if (ms === undefined) return false
  g.timer = $.clock.after(ms, () => {
    g.timer = undefined
    void check($, g, round).catch(() => undefined)
  })
  return true
}

// A pause: compact for a pressed key or at the automatic line, or hint once.
async function check($: Api, g: Gate, round: number): Promise<void> {
  if (g.compacting) return
  const isAuto = g.pending === undefined
  let keep = ''
  if (g.pending) {
    keep = g.pending.keep
  } else {
    const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
    const m = measure(usage.context)
    if (m === undefined || (m.share >= AUTO_AT && g.gaveUp)) return
    if (m.share < AUTO_AT) {
      if (m.share >= HINT_AT && !g.hinted) {
        g.hinted = true
        await $.session.append({
          message: {
            type: 'user',
            content: [
              {
                type: 'text',
                text: `【压缩键插件】主对话的记忆${m.line ? '已经走到自动压缩线的' : '已经用了'} ${m.share}%。如果手头的事告一段落，可以按压缩键（press），在 keep 里写清要保留什么；还在做事的话就先不用。`,
              },
            ],
          },
        })
      }
      return
    }
  }
  g.compacting = true
  if (round === 0) $.ui.toast('正在整理记忆…')
  let refusal: string | undefined
  try {
    const res = g.headless
      ? (await $.command.run({ command: 'compact', args: keep }), { skip: undefined })
      : await $.session.compact(keep ? { instructions: keep } : {})
    if (res.skip === undefined) {
      $.ui.toast('记忆整理好了 ✓')
      reset(g)
      g.lastRefusal = undefined
    } else {
      $.ui.toast(`这次没压缩：${res.skip}`)
      g.pending = undefined
      g.gaveUp = true
    }
  } catch (err) {
    refusal = err instanceof Error ? err.message : String(err)
  } finally {
    g.compacting = false
  }
  if (refusal === undefined) return
  if (!g.headless && HEADLESS.test(refusal)) {
    // Not a refusal to wait out: switch to the /compact command and go now.
    g.headless = true
    return check($, g, round === 0 ? 1 : round)
  }
  g.lastRefusal = refusal
  $.ui.log(`compact-key: compaction refused on try ${round + 1}: ${refusal}`, { to: 'debug' })
  if (schedule($, g, round + 1)) return
  // Out of tries for this pause; a pressed key waits for the next one.
  if (isAuto) g.gaveUp = true
  $.ui.toast(isAuto ? '自动压缩没成功，先停一停' : '压缩没成功，下一轮说完再试')
}

export const register: Register = (on, options) => {
  const g: Gate = { hinted: false, compacting: false, gaveUp: false, headless: false }

  on('session.start', ($, e, next) => {
    // No person at a REPL (`-p`, the SDK, a cloud session): compact by command.
    g.headless = !e.isInteractive
    const tools = [
      {
        name: 'press',
        description: PRESS_DESC,
        isDeferred: false as const,
        inputSchema: {
          type: 'object',
          properties: {
            keep: {
              type: 'string',
              description: '这次压缩要特别保留、强调的内容，会作为 /compact 的附加说明',
            },
          },
          required: ['keep'],
          additionalProperties: false,
        },
      },
      { name: 'meter', description: METER_DESC, isDeferred: false as const, isReadOnly: true as const },
    ]
    return Promise.all(tools.map(t => $.tool.register(t)))
      .catch(() => undefined)
      .then(() => next(e))
  })

  on('tool.run', { tool: 'mcp__compact-key__press' }, ($, e) => {
    if (e.agentId) return { deny: '压缩键只给主对话用，子代理不能按。' }
    const raw = (e as Record<string, unknown>).keep
    g.pending = { keep: typeof raw === 'string' ? raw.trim() : '' }
    $.ui.toast('哥哥按了压缩键：这句说完就整理记忆')
    // A registered tool's result must be a string (or blocks), not an object.
    return { result: '好的：这一轮回复说完、对话空闲下来后就会压缩。照常把话说完就行。' }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: '压缩键插件出错了，这次没按成。' }))

  on('tool.run', { tool: 'mcp__compact-key__meter' }, async $ => {
    let text = '现在读不到记忆用量。'
    try {
      const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
      const m = measure(usage.context)
      if (m) {
        const tk = m.tokens !== undefined ? `（约 ${wan(m.tokens)} 万 / ${wan(m.window)} 万 token）` : ''
        text =
          `主对话的记忆已用 ${m.percent}%${tk}。` +
          (m.line
            ? `自动压缩线在 ${wan(m.line)} 万，现在走到了这条线的 ${m.share}%；走到 ${AUTO_AT}% 时插件会趁空闲自己压缩。`
            : `到 ${AUTO_AT}% 时插件会在空闲时自动压缩。`)
      }
    } catch {
      /* keep the fallback text */
    }
    if (g.lastRefusal) text += `（上次压缩被引擎拒绝：${g.lastRefusal}）`
    return { result: text }
  }).catch(($, e, next) => (next.called ? next(e) : { result: '现在读不到记忆用量。' }))

  on('session.state', async ($, e, next) => {
    const r = await next(e)
    // Idle: try a moment later. Busy or waiting: a turn or a question to the
    // person is under way, so wait for the next pause.
    if (e.status === 'idle') schedule($, g, 0)
    else stop(g)
    return r
  })

  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined && r.skip === undefined) reset(g)
    return r
  }).catch(($, e, next) => next(e)) // an error here never holds up a compaction
}
