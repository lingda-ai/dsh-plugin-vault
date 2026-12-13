import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rejectUntrusted } from '../lib/admission.js'

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(key, value) {
      this.headers[key] = value
    },
    end(body) {
      this.body = body
    },
  }
}

const req = { method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } }

test('401 原样拒绝，不碰路由', () => {
  const res = mockRes()
  assert.equal(rejectUntrusted(req, res, { requestRejection: () => 401 }), true)
  assert.equal(res.statusCode, 401)
  assert.equal(JSON.parse(res.body).error, 'unauthenticated')
})

test('403 原样拒绝，标记 untrusted', () => {
  const res = mockRes()
  assert.equal(rejectUntrusted(req, res, { requestRejection: () => 403 }), true)
  assert.equal(res.statusCode, 403)
  assert.equal(JSON.parse(res.body).error, 'untrusted')
})

test('宿主放行时继续路由', () => {
  const res = mockRes()
  assert.equal(rejectUntrusted(req, res, { requestRejection: () => undefined }), false)
  assert.equal(res.body, '')
})

test('没有 connection 或旧宿主时保持原行为', () => {
  assert.equal(rejectUntrusted(req, mockRes(), null), false)
  assert.equal(rejectUntrusted(req, mockRes(), {}), false)
})

test('准入抛错时失败关闭，不能放行', () => {
  const res = mockRes()
  assert.equal(rejectUntrusted(req, res, { requestRejection: () => { throw new Error('boom') } }), true)
  assert.equal(res.statusCode, 403)
})
