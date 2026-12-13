/**
 * DSH 宿主路由准入。
 *
 * `webServer.register` 注册的路由不在宿主自己的路由表里，DSH 不会替插件做
 * Host / Origin 围栏和浏览器登录态校验。浏览器里打开的任意网页都可以按地址
 * 调用这些本地路由，因此每条路由在碰请求体之前必须先问宿主：
 *
 *   connection.requestRejection(req)
 *
 * 返回 401 / 403 就原样拒绝；返回 undefined / 0 才放行。
 * 旧宿主没有 connection 服务时保持原行为，不能因为缺服务把插件整体弄坏。
 */
export function rejectUntrusted(req, res, connection) {
  if (!connection || typeof connection.requestRejection !== 'function') return false
  let status
  try {
    status = connection.requestRejection(req)
  } catch {
    // 宿主答不出来时失败关闭，不能把路由退回给浏览器。
    status = 403
  }
  if (status !== 401 && status !== 403) return false
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify({ error: status === 401 ? 'unauthenticated' : 'untrusted' }))
  return true
}
