import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DesktopSession } from '../lib/session.mjs'
import { chat } from '../lib/chat.mjs'

function fakeSession() {
  const s = new DesktopSession({ uid: 'x' })
  s.json = async () => ({})
  return s
}

test('noteChallenge 设置 5 分钟冷却', () => {
  const s = fakeSession()
  s.noteChallenge()
  assert.ok(s.challengeLeft() > 290_000)
  assert.ok(s.challengeLeft() <= 300_000)
})

test('冷却会随时间衰减，到期后可请求', async () => {
  const s = fakeSession()
  s.noteChallenge(30)
  assert.ok(s.challengeLeft() > 0)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(s.challengeLeft(), 0)
})

test('冷却期内 chat 直接本地拒绝，不打上游', async () => {
  // 之前的探针 /alice/user/launch 在对话仍被风控拦着时照样 200，
  // 导致每次重试都清冷却、再撞一次 429。现在冷却期内必须完全不出网。
  const s = fakeSession()
  s.ready = async () => {}
  s.models = async () => { throw new Error('不该走到取模型') }
  s.request = async () => { throw new Error('不该发上游请求') }
  s.noteChallenge()
  const response = await chat(s, new Request('https://www.doubao.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'doubao-auto', messages: [{ role: 'user', content: '你好' }] }),
  }))
  assert.equal(response.status, 403)
  const header = response.headers.get('X-Magpie-Refused')
  assert.ok(header, '应带 X-Magpie-Refused，阻止 magpie 换账号重试')
  const body = await response.json()
  assert.equal(body.error.code, 'captcha_required')
  assert.match(body.error.message, /冷却/)
})

test('冷却期内重复调用不会把冷却时间越推越长或提前解除', async () => {
  const s = fakeSession()
  s.ready = async () => {}
  s.request = async () => { throw new Error('不该发上游请求') }
  s.noteChallenge()
  const before = s.challengeLeft()
  const call = () => chat(s, new Request('https://www.doubao.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'doubao-auto', messages: [{ role: 'user', content: '你好' }] }),
  }))
  for (let i = 0; i < 3; i++) assert.equal((await call()).status, 403)
  assert.ok(s.challengeLeft() <= before, '重复被拒不应延长冷却')
})
