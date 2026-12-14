/* 云端同步：基于 Supabase（PostgREST）。
 * 未配置 cloud-config.js 时 init() 返回 false，主程序自动退回纯本机模式。
 * 写入走 RPC 函数 oj_submit（只在分数变高时更新），读取走表查询；
 * 网络抖动/限流时自动重试 3 次，教师端显示具体失败原因。 */
(function () {
  'use strict';
  var cfg = window.OJ_CLOUD_CONFIG || {};
  var base = String(cfg.url || '').replace(/\/+$/, '');
  var key = String(cfg.anonKey || '');
  var ok = !!(base && key);
  var listeners = [];

  function headers() {
    var h = { 'apikey': key, 'Content-Type': 'application/json', 'Prefer': 'return=minimal' };
    // 旧版 anon key 是 JWT，可同时放进 Authorization；新版 sb_publishable_ 只需 apikey
    if (/^eyJ/.test(key)) h['Authorization'] = 'Bearer ' + key;
    return h;
  }

  function studentKey(name, klass) {
    return String(name || '').trim() + '|' + String(klass || '').trim();
  }
  // 兼容老格式：老数据用「初一(N)班 M号」，新登录生成「初2029级(N)班 M号」。
  // 写入仍用新格式；读取时两种键都查，避免老成绩丢失。
  function canonKlass(s) { return String(s || '').replace(/^初2029级(?=\()/, '初一'); }

  function init() { return ok; }
  function onChange(cb) { if (typeof cb === 'function') listeners.push(cb); }
  function emit(v) { listeners.forEach(function (f) { try { f(v); } catch (e) {} }); }

  // 失败重试：网络抖动/限流时最多再试 3 次
  function withRetry(fn, left) {
    return fn().then(function (r) {
      if (r.ok || (left || 0) <= 0) return r;
      return withRetry(fn, (left || 0) - 1);
    });
  }

  function request(path, opts) {
    return fetch(base + path, opts).then(function (r) {
      if (!r.ok) return { ok: false, rows: [], reason: 'HTTP ' + r.status };
      return r.text().then(function (t) {
        var rows = [];
        try { rows = t ? JSON.parse(t) : []; } catch (e) { rows = []; }
        return { ok: true, rows: rows, reason: '' };
      });
    }).catch(function (e) {
      return { ok: false, rows: [], reason: String(e && e.message || e) };
    });
  }

  /* 上报一次提交：score 只会变大不会变小 */
  function push(rec) {
    if (!ok) return Promise.resolve({ ok: false, reason: 'offline' });
    var body = {
      p_name: String(rec.name || ''),
      p_klass: String(rec.klass || ''),
      p_pid: String(rec.pid || ''),
      p_score: Number(rec.score) || 0,
      p_max: Number(rec.maxScore) || 0,
      p_status: String(rec.status || ''),
      p_tries: Number(rec.tries) || 1,
      p_machine: String(rec.machineId || '')
    };
    return withRetry(function () {
      return request('/rest/v1/rpc/oj_submit', {
        method: 'POST', headers: headers(), body: JSON.stringify(body)
      });
    }, 3).then(function (r) { return { ok: r.ok, reason: r.reason }; });
  }

  function pullMine(name, klass) {
    if (!ok) return Promise.resolve({ ok: false, rows: [], reason: 'offline' });
    var n = String(name || '').trim(), k = String(klass || '').trim();
    var keys = ['student_key.eq.' + studentKey(n, k)];
    var old = canonKlass(k);
    if (old !== k) keys.push('student_key.eq.' + n + '|' + old);
    var q = '/rest/v1/oj_scores?select=*&or=' +
      encodeURIComponent('(' + keys.join(',') + ')') + '&order=pid.asc';
    return withRetry(function () { return request(q, { headers: headers() }); }, 3)
      .then(function (r) { return { ok: r.ok, rows: r.rows, reason: r.reason }; });
  }

  /* sinceIso 为空时全量拉取；否则只取该时间之后有变动的记录（增量）
   * Supabase 单次最多返回 1000 行，这里按页拉取直到取完 */
  function pullAll(sinceIso) {
    if (!ok) return Promise.resolve({ ok: false, rows: [], reason: 'offline' });
    var PAGE = 1000, all = [];
    function fetchPage(offset) {
      var q = '/rest/v1/oj_scores?select=*&order=submitted_at.asc,id.asc&limit=' + PAGE + '&offset=' + offset;
      if (sinceIso) q += '&submitted_at=gt.' + encodeURIComponent(sinceIso);
      return withRetry(function () { return request(q, { headers: headers() }); }, 3).then(function (r) {
        if (!r.ok) return { ok: false, rows: [], reason: r.reason || '读取失败' };
        all = all.concat(r.rows);
        if (r.rows.length < PAGE || all.length >= 200000) return { ok: true, rows: all, reason: '' };
        return fetchPage(offset + PAGE);
      });
    }
    return fetchPage(0);
  }

  window.OJCloud = {
    init: init,
    onChange: onChange,
    emit: emit,
    push: push,
    pullMine: pullMine,
    pullAll: pullAll,
    studentKey: studentKey,
    get configured() { return ok; }
  };
})();
