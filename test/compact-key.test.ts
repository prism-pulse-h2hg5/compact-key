import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PRESS = 'mcp__compact-key__press'
const METER = 'mcp__compact-key__meter'

async function setup(on: On, $: any, percent: number | undefined, interactive = true) {
  const clock = mock.clock(on)
  const session = mock.session(on)
  const state = {
    percent,
    tokens: 288000,
    window: 400000,
    threshold: undefined as number | undefined,
    compactCalls: [] as Array<string | undefined>,
    rejectFirst: false,
    usedReject: false,
    alwaysReject: false,
    commandCalls: [] as Array<[string, string]>,
  }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('ui.toast', () => ({ value: undefined }) as any)
  on('ui.log', () => ({ value: undefined }) as any)
  on('tool.register', (_, e) => ({ value: { tool: `mcp__compact-key__${e.name}` } }) as any)
  on('session.usage', (_, e: any) => {
    const context: any = { tokens: state.tokens, window: state.window, percent: state.percent }
    if (e?.breakdown && state.threshold) {
      context.breakdown = { autoCompactThreshold: state.threshold, isAutoCompactEnabled: true }
    }
    return { value: { context } } as any
  })
  on('command.run', (_, e: any) => {
    state.commandCalls.push([e.command, e.args])
    return { text: '' } as any
  })
  on('session.compact', (_, e) => {
    state.compactCalls.push(e.instructions)
    if (state.alwaysReject || (state.rejectFirst && !state.usedReject)) {
      state.usedReject = true
      throw new Error('turn running')
    }
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as any
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: interactive })
  return { clock, session, state }
}

// The session turns idle and the first try comes due, 2 s later.
const idle = async ($: any, clock: { advance: (ms: number) => Promise<void> }) => {
  await $.session.state({ status: 'idle' })
  await clock.advance(2000)
}

test('main press: compacts with keep once the turn is over, not at the instant of idle', async ($, on) => {
  const { clock, state } = await setup(on, $, 10)
  const r = await $.tool.call({ tool: PRESS, keep: '  记住计划  ' } as any)
  expect(JSON.stringify(r)).toContain('这一轮回复说完')
  await clock.advance(60000)
  expect(state.compactCalls.length).toBe(0)
  await $.session.state({ status: 'idle' })
  await clock.settle()
  expect(state.compactCalls.length).toBe(0)
  await clock.advance(2000)
  expect(state.compactCalls).toEqual(['记住计划'])
})

test('subagent press is denied and nothing compacts', async ($, on) => {
  const { clock, state } = await setup(on, $, 10)
  const r: any = await $.tool.call({ tool: PRESS, keep: 'x', agentId: 'a1' } as any)
  expect(JSON.stringify(r)).toContain('子代理不能按')
  await idle($, clock)
  expect(state.compactCalls.length).toBe(0)
})

test('90% without press compacts once, no instructions', async ($, on) => {
  const { clock, state } = await setup(on, $, 90)
  await idle($, clock)
  expect(state.compactCalls).toEqual([undefined])
})

test('75% hints once only', async ($, on) => {
  const { clock, session, state } = await setup(on, $, 75)
  await idle($, clock)
  expect(session.appended().length).toBe(1)
  expect(JSON.stringify(session.appended()[0])).toContain('75%')
  await idle($, clock)
  expect(session.appended().length).toBe(1)
  expect(state.compactCalls.length).toBe(0)
})

test('50% does nothing', async ($, on) => {
  const { clock, session, state } = await setup(on, $, 50)
  await idle($, clock)
  expect(session.appended().length).toBe(0)
  expect(state.compactCalls.length).toBe(0)
})

test('a refused compaction is tried again a few seconds later', async ($, on) => {
  const { clock, state } = await setup(on, $, 10)
  state.rejectFirst = true
  await $.tool.call({ tool: PRESS, keep: 'k' } as any)
  await idle($, clock)
  expect(state.compactCalls).toEqual(['k'])
  await clock.advance(5000)
  expect(state.compactCalls).toEqual(['k', 'k'])
  await idle($, clock)
  await clock.advance(60000)
  expect(state.compactCalls.length).toBe(2)
})

test('a turn starting cancels the try; the next pause makes it', async ($, on) => {
  const { clock, state } = await setup(on, $, 10)
  await $.tool.call({ tool: PRESS, keep: 'p' } as any)
  await $.session.state({ status: 'idle' })
  await clock.advance(1000)
  await $.session.state({ status: 'busy' })
  await clock.advance(60000)
  expect(state.compactCalls.length).toBe(0)
  await idle($, clock)
  expect(state.compactCalls).toEqual(['p'])
})

test('a pressed key refused at every try waits for the next pause', async ($, on) => {
  const { clock, state } = await setup(on, $, 10)
  state.alwaysReject = true
  await $.tool.call({ tool: PRESS, keep: 'w' } as any)
  await idle($, clock)
  await clock.advance(70000)
  expect(state.compactCalls.length).toBe(4)
  state.alwaysReject = false
  await idle($, clock)
  expect(state.compactCalls.slice(4)).toEqual(['w'])
})

test('auto compaction rests after every try is refused, until one succeeds', async ($, on) => {
  const { clock, state } = await setup(on, $, 90)
  state.alwaysReject = true
  await idle($, clock)
  await clock.advance(70000)
  expect(state.compactCalls.length).toBe(4)
  await idle($, clock)
  await clock.advance(70000)
  expect(state.compactCalls.length).toBe(4)
  // A press still works, and a success turns the automatic one back on.
  state.alwaysReject = false
  await $.tool.call({ tool: PRESS, keep: 'again' } as any)
  await idle($, clock)
  expect(state.compactCalls.slice(4)).toEqual(['again'])
  await idle($, clock)
  expect(state.compactCalls.slice(4)).toEqual(['again', undefined])
})

test('meter reports percent', async ($, on) => {
  await setup(on, $, 72)
  const r = await $.tool.call({ tool: METER } as any)
  expect(JSON.stringify(r)).toContain('72%')
  expect(JSON.stringify(r)).toContain('28.8 万 / 40.0 万')
})

test('tool results are plain strings, as a registered tool must return', async ($, on) => {
  await setup(on, $, 72)
  const pressed = await $.tool.call({ tool: PRESS, keep: 'k' } as any)
  const metered = await $.tool.call({ tool: METER } as any)
  expect(typeof (pressed as any).result).toBe('string')
  expect(typeof (metered as any).result).toBe('string')
})

test('1M window: measures toward the auto-compact line, not the window', async ($, on) => {
  const { clock, session, state } = await setup(on, $, 34)
  Object.assign(state, { tokens: 340000, window: 1000000, threshold: 400000 })
  const r = await $.tool.call({ tool: METER } as any)
  expect(JSON.stringify(r)).toContain('自动压缩线在 40.0 万')
  expect(JSON.stringify(r)).toContain('这条线的 85%')
  await idle($, clock)
  expect(state.compactCalls).toEqual([undefined])
  // Further from the line: a hint, worded for the line, and no compaction.
  Object.assign(state, { tokens: 300000, percent: 30 })
  await idle($, clock)
  expect(JSON.stringify(session.appended()[0])).toContain('自动压缩线的 75%')
  expect(state.compactCalls.length).toBe(1)
})

test('headless session: a pressed key runs /compact with keep instead', async ($, on) => {
  const { clock, state } = await setup(on, $, 10, false)
  await $.tool.call({ tool: PRESS, keep: '记住计划' } as any)
  await idle($, clock)
  await clock.settle()
  expect(state.commandCalls).toEqual([['compact', '记住计划']])
  const m = await $.tool.call({ tool: METER } as any)
  expect(JSON.stringify(m)).not.toContain('拒绝')
  // The key is used up: the next pause compacts nothing.
  await idle($, clock)
  await clock.advance(70000)
  expect(state.commandCalls.length).toBe(1)
})
