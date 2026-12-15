/* 主应用：路由、页面渲染、答题交互、教师端 */
(function () {
  'use strict';
  var DATA = window.OJ_DATA, Store = window.OJStore, Judge = window.OJJudge;
  var allWeeks = DATA.weeks;
  var allProblems = allWeeks.reduce(function (a, w) { return a.concat(w.problems.map(function (p) { return Object.assign({ week: w.id, weekTitle: w.title, exam: !!w.exam }, p); })); }, []);
  var app = document.getElementById('app');
  var modal = document.getElementById('modal');
  var editorState = { code: '', problemId: '' };
  var teacherUnlocked = false;
  var teacherMode = false;          // 教师账号登录：无学生身份，只进教师端
  var switchClassFilter = '';
  var teacherClassFilter = '';
  var teacherSort = { key: 'completion', dir: 'desc' };
  var TEACHER_LOGIN = { name: 'admin', c: 0, k: 0 };
  var TEST_LOGIN = { name: '测试', c: 0, k: 0 };
  var Cloud = window.OJCloud;
  var cloudOK = false;
  var cloudState = 'off';
  var cloudAt = 0;
  var cloudError = '';
  if (Cloud) {
    Cloud.onChange(function (v) {
      cloudOK = v;
      if (v) {
        flushPending();
        var c = Store.current();
        if (c) restoreMine(c.name, c.klass);
        if (teacherUnlocked) syncClass();
      } else if (teacherUnlocked) render();
    });
    cloudOK = Cloud.init();
    if (cloudOK) cloudState = 'idle';
  }

  /* ---------- 工具 ---------- */
  function isTeacherAccount(name, cNo, no) {
    return name === TEACHER_LOGIN.name && cNo === TEACHER_LOGIN.c && no === TEACHER_LOGIN.k;
  }
  function isTestAccount(name, cNo, no) {
    return name === TEST_LOGIN.name && cNo === TEST_LOGIN.c && no === TEST_LOGIN.k;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function hashPwd(s) {
    var h = 5381; s = String(s);
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16).padStart(8, '0');
  }
  function pwdMatch(input, stored) {
    return hashPwd(input) === String(stored) || String(input) === String(stored);
  }
  function hl(code) {
    var re = /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#[^\n]*|\b(?:and|as|assert|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|not|or|pass|raise|return|True|try|while|with|yield)\b|\b\d+(?:\.\d+)?\b)/g;
    var out = '', last = 0, m;
    while ((m = re.exec(code)) !== null) {
      out += esc(code.slice(last, m.index));
      var t = m[0], cls = /^["']/.test(t) ? 'str' : /^#/.test(t) ? 'com' : /^\d/.test(t) ? 'num' : 'kw';
      out += '<span class="hl-' + cls + '">' + esc(t) + '</span>';
      last = re.lastIndex;
    }
    return out + esc(code.slice(last));
  }
  function mdInline(s) {
    return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }
  function problemById(id) { return allProblems.find(function (p) { return p.id === id; }); }
  function weekById(id) { return allWeeks.find(function (w) { return w.id === Number(id); }); }
  function typeName(t) { return { choice: '单选题', judge: '判断题', output: '读程序', fill: '代码填空', code: '编程题' }[t] || t; }
  function statusName(s) { return { AC: '通过', WA: '答案错误', CE: '语法错误', TLE: '运行超时', RE: '运行错误' }[s] || s; }
  function rec(pid) { var s = Store.current(); return s && s.submissions[pid] || null; }
  function isSolved(pid) { var r = rec(pid), p = problemById(pid); return !!(r && p && (r.bestScore || r.score || 0) >= p.points); }
  function scoreOf(pid) { var r = rec(pid); return r ? (r.bestScore || r.score || 0) : 0; }
  function download(name, text) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
  }
  function fileStamp() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }
  function toast(msg, kind) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(t._timer); t._timer = setTimeout(function () { t.className = 'toast'; }, 2600);
  }
  function unlockCheck(weekId) {
    if (!Store.settings.sequentialUnlock || weekId <= 1) return true;
    var prev = weekById(weekId - 1);
    // 解锁只看基础任务，进阶题不拦人
    var basic = prev.problems.filter(function (p) { return !p.adv; });
    var got = basic.reduce(function (a, p) { return a + scoreOf(p.id); }, 0);
    var max = basic.reduce(function (a, p) { return a + p.points; }, 0);
    return got >= max * 0.6;
  }
  // 进阶题按 a1→a2→a3 链式解锁：前一道满分才开下一道
  function advOrd(id) { var m = String(id).match(/-a(\d+)$/); return m ? Number(m[1]) : 99; }
  function pidWeek(id) { var m = String(id).match(/^w(\d+)-/); return m ? Number(m[1]) : 0; }
  function advUnlocked(p) {
    if (!p.adv) return true;
    var wid = p.week || pidWeek(p.id);
    if (!wid || !unlockCheck(wid)) return false;
    var w = weekById(wid);
    if (!w) return true;
    var advs = w.problems.filter(function (x) { return x.adv; })
      .sort(function (a, b) { return advOrd(a.id) - advOrd(b.id); });
    var idx = advs.findIndex(function (x) { return x.id === p.id; });
    return idx <= 0 || isSolved(advs[idx - 1].id);
  }

  /* ---------- 路由 ---------- */
  function route() {
    var h = (location.hash || '#/home').replace(/^#\/?/, '');
    var parts = h.split('/').filter(Boolean);
    return { page: parts[0] || 'home', arg: parts[1] || '' };
  }
  function go(path) { location.hash = '#/' + path; }

  /* ---------- 身份 ---------- */
  var ROSTER = window.OJ_ROSTER || [];
  function rosterFind(name, grade, cNo, kNo) {
    return ROSTER.find(function (r) {
      return r.n === name && (r.g || Store.defaultGrade) === grade && r.c === cNo && r.k === kNo;
    }) || null;
  }
  // 分组键：年级 + 班号，避免不同年级同班号混在一起
  function classGroupKey(klass) {
    var g = Store.gradeOf(klass) || '其他年级';
    var c = Store.classNo(klass);
    return g + '|' + (c === null ? '其他' : c);
  }
  function classGroupLabel(klass) {
    var g = Store.gradeOf(klass) || '其他年级';
    var c = Store.classNo(klass);
    return g + (c === null ? '' : '(' + c + ')班');
  }
  // 班级下拉排序：年级按预设顺序，班号按数字升序，其他年级/未知班号排最后
  function groupKeyCompare(a, b) {
    function parts(k) {
      var p = String(k).split('|');
      return { g: p[0] || '', c: p[1] || '' };
    }
    var pa = parts(a), pb = parts(b);
    var ga = Store.grades.indexOf(pa.g), gb = Store.grades.indexOf(pb.g);
    if (ga < 0) ga = Store.grades.length;
    if (gb < 0) gb = Store.grades.length;
    if (ga !== gb) return ga - gb;
    var ca = parseInt(pa.c, 10), cb = parseInt(pb.c, 10);
    if (isNaN(ca)) ca = 9999;
    if (isNaN(cb)) cb = 9999;
    if (ca !== cb) return ca - cb;
    return String(a).localeCompare(String(b), 'zh');
  }
  function switchChips(existing) {
    var groups = {};
    existing.forEach(function (s) {
      var k = classGroupKey(s.klass);
      (groups[k] = groups[k] || []).push(s);
    });
    var keys = Object.keys(groups).sort(groupKeyCompare);
    if (switchClassFilter !== '' && !groups[switchClassFilter]) switchClassFilter = '';
    var list = switchClassFilter !== '' ? groups[switchClassFilter] : existing;
    return '<div class="identity-existing">' +
      '<div class="switch-bar"><span class="muted small">切换身份</span>' +
      '<select id="switch-class" class="switch-select">' +
      '<option value="">全部班级 · ' + existing.length + ' 人</option>' +
      keys.map(function (k) {
        return '<option value="' + esc(k) + '"' + (switchClassFilter == k ? ' selected' : '') + '>' + esc(classGroupLabel(groups[k][0].klass)) + ' · ' + groups[k].length + ' 人</option>';
      }).join('') + '</select></div>' +
      '<div class="chip-row">' + list.map(function (s) {
        return '<button class="chip" data-act="switch" data-id="' + esc(s.id) + '">' + esc(s.name) + ' · ' + esc(s.klass) + '</button>';
      }).join('') + '</div></div>';
  }
  function renderIdentity() {
    var existing = Store.visibleStudents();
    modal.innerHTML = '<div class="modal-card identity-card">' +
      '<div class="identity-head"><div class="logo-mark">OJ</div><h1>' + esc(Store.settings.siteTitle) + '</h1></div>' +
      '<div class="identity-body">' +
      '<form id="identity-form">' +
      '<label>年级<select name="grade" required>' + Store.grades.map(function (g) {
        return '<option value="' + esc(g) + '"' + (g === Store.defaultGrade ? ' selected' : '') + '>' + esc(g) + '</option>';
      }).join('') + '</select></label>' +
      '<label>姓名<input name="name" required maxlength="20" placeholder="张小明" autocomplete="off"></label>' +
      '<label>班级<input name="klassNo" type="number" required min="0" max="99" placeholder="18" autocomplete="off"></label>' +
      '<label>学号<input name="no" type="number" required min="0" max="99" placeholder="30" autocomplete="off"></label>' +
      '<button class="btn primary big" type="submit">进入</button></form>' +
      (teacherUnlocked && existing.length ? switchChips(existing) : '') +
      '</div></div>';
    modal.classList.add('show');
  }
  function closeModal() { modal.classList.remove('show'); modal.innerHTML = ''; }

  /* ---------- 布局 ---------- */
  function shell(active, body) {
    var s = Store.current(), pg = Store.progress(s);
    var who = s ? esc(s.name) + ' · ' + esc(s.klass) : '教师';
    var nav = teacherMode ? [['teacher', '教师']]
      : [['home', '课程'], ['progress', '成绩'], ['board', '排行']];
    var right = (s ? '<span class="score-pill" title="累计得分">' + pg.score + ' / ' + pg.max + '</span>' : '') +
      (teacherUnlocked
        ? '<button class="user-btn" data-act="identity" title="切换身份">' + who + '</button>'
        : '<span class="user-btn user-static">' + who + '</span>') +
      (teacherMode || !teacherUnlocked
        ? '<button class="exit-btn" data-act="' + (teacherMode ? 'teacher-logout' : 'logout') + '" title="退出">退出</button>'
        : '');
    return '<header class="topbar"><div class="topbar-inner">' +
      '<a class="brand" href="#/home"><span class="logo-mark small">OJ</span><span class="brand-txt">' + esc(Store.settings.siteTitle) + '</span></a>' +
      '<nav class="nav">' + nav.map(function (n) {
        return '<a href="#/' + n[0] + '" class="' + (active === n[0] ? 'active' : '') + '">' + n[1] + '</a>';
      }).join('') + '</nav>' +
      '<div class="topbar-right">' + right + '</div>' +
      '</div></header><main class="main">' + body + '</main>' +
      '<footer class="footer">' + DATA.meta.totalProblems + ' 题 / ' + DATA.meta.totalPoints + ' 分</footer>';
  }

  /* ---------- 首页 ---------- */
  // 周卡片统计：进度只看基础任务，进阶单独计数
  function weekBasicStats(w, sub) {
    var done = 0, total = 0, score = 0, max = 0, aDone = 0, aTotal = 0;
    w.problems.forEach(function (p) {
      var r = sub[p.id];
      if (p.adv) { aTotal++; if (r && (r.bestScore || r.score || 0) >= p.points) aDone++; return; }
      total++; max += p.points;
      if (r) {
        score += r.bestScore || r.score || 0;
        if ((r.bestScore || r.score || 0) >= p.points) done++;
      }
    });
    return { done: done, total: total, score: score, max: max, aDone: aDone, aTotal: aTotal };
  }
  function renderHome() {
    var pg = Store.progress(Store.current());
    var sub = Store.current().submissions;
    var cards = allWeeks.map(function (w) {
      var p = weekBasicStats(w, sub);
      var pct = p.max ? Math.round(p.score / p.max * 100) : 0;
      var locked = !unlockCheck(w.id);
      return '<a class="week-card ' + (pct === 100 ? 'done' : '') + ' ' + (locked ? 'locked' : '') + ' ' + (w.exam ? 'exam' : '') + '" ' +
        (locked ? 'data-act="locked"' : 'href="#/week/' + w.id + '"') + '>' +
        '<div class="wc-head"><span class="wc-no">W' + String(w.id).padStart(2, '0') + '</span>' +
        (w.exam ? '<span class="tag exam-tag">测评</span>' : '') + (pct === 100 ? '<span class="tag ok-tag">基础完成</span>' : '') + '</div>' +
        '<h3>' + esc(w.title) + '</h3><p class="wc-topic">' + esc(w.topic) + '</p>' +
        '<div class="wc-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="wc-foot"><span>基础 ' + p.done + '/' + p.total + (p.aTotal ? ' · 进阶 ' + p.aDone + '/' + p.aTotal : '') + '</span><span>' + p.score + '/' + p.max + ' 分</span></div>' +
        (locked ? '<div class="wc-lock">未解锁</div>' : '') + '</a>';
    }).join('');
    var body = '<section class="hero"><div class="hero-txt"><h1>' + allWeeks.length + ' 周课程</h1>' +
      '<div class="hero-actions"><a class="btn primary" href="#/week/' + Math.min(allWeeks.length, allWeeks.findIndex(function (w) { var p = weekBasicStats(w, sub); return p.done < p.total; }) + 1 || 1) + '">继续学习</a>' +
      '<a class="btn ghost" href="#/progress">成绩</a></div></div>' +
      '<div class="hero-stats"><div><b>' + pg.solved + '</b><span>通过题数</span></div><div><b>' + pg.score + '</b><span>累计得分</span></div>' +
      '<div><b>' + Math.round(pg.score / pg.max * 100) + '%</b><span>学期进度</span></div></div></section>' +
      '<section class="section"><div class="section-head"><h2>课程目录</h2></div>' +
      '<div class="week-grid">' + cards + '</div></section>';
    return shell('home', body);
  }

  /* ---------- 周详情 ---------- */
  function renderWeek(id) {
    var w = weekById(id);
    if (!w) return shell('home', '<div class="empty"><a href="#/home">返回</a></div>');
    var sub = Store.current().submissions;
    function probRow(p, i) {
      var r = sub[p.id], solved = isSolved(p.id), open = advUnlocked(p);
      return '<a class="prob-row' + (open ? '' : ' locked') + '" ' +
        (open ? 'href="#/problem/' + p.id + '"' : 'data-act="adv-locked"') + '>' +
        '<span class="pr-no">' + String(i + 1).padStart(2, '0') + '</span>' +
        '<span class="pr-status ' + (solved ? 'ok' : (r ? 'try' : '')) + '">' + (solved ? '✓' : (r ? '·' : '')) + '</span>' +
        '<span class="pr-main"><b>' + esc(p.title) + '</b></span>' +
        '<span class="tag">' + typeName(p.type) + '</span>' +
        (p.adv ? '<span class="tag adv-tag">进阶</span>' : '') +
        (open ? '<span class="pr-score">' + (r ? (r.bestScore || r.score) : 0) + '/' + p.points + '</span>'
              : '<span class="pr-score pr-lock">未解锁</span>') + '</a>';
    }
    var basics = w.problems.filter(function (p) { return !p.adv; });
    var advs = w.problems.filter(function (p) { return p.adv; });
    var body = '<div class="crumb"><a href="#/home">课程</a> / 第 ' + w.id + ' 周</div>' +
      '<section class="week-head"><div><span class="tag big-tag">' + (w.exam ? '阶段测评' : 'W' + String(w.id).padStart(2, '0')) + '</span>' +
      '<h1>' + esc(w.title) + '</h1><p class="muted">' + esc(w.topic) + '</p></div>' +
      '<a class="btn ghost" href="#/week/' + (w.id > 1 ? w.id - 1 : 1) + '">上一周</a>' +
      '<a class="btn ghost" href="#/week/' + (w.id < allWeeks.length ? w.id + 1 : allWeeks.length) + '">下一周</a></section>' +
      '<section class="knowledge no-copy"><h2>知识点</h2><ul>' + w.knowledge.map(function (k) { return '<li>' + mdInline(k) + '</li>'; }).join('') + '</ul></section>' +
      '<section class="section"><div class="section-head"><h2>基础任务</h2><span class="muted">' + basics.length + ' 题 · ' + basics.reduce(function (a, p) { return a + p.points; }, 0) + ' 分</span></div>' +
      '<div class="prob-list">' + basics.map(probRow).join('') + '</div></section>' +
      (advs.length ? '<section class="section"><div class="section-head"><h2>进阶挑战</h2><span class="muted">' + advs.length + ' 题 · ' + advs.reduce(function (a, p) { return a + p.points; }, 0) + ' 分 · 逐题解锁</span></div>' +
      '<div class="prob-list">' + advs.map(probRow).join('') + '</div></section>' : '');
    return shell('home', body);
  }

  /* ---------- 答题页 ---------- */
  function answerArea(p) {
    var r = rec(p.id);
    var saved = r ? (r.lastAnswer !== undefined ? r.lastAnswer : '') : '';
    var key = window.OJAnswers.get(p.id).answer;
    if (p.type === 'choice') {
      return '<div class="options no-copy">' + p.options.map(function (o, i) {
        return '<label class="option ' + (Number(saved) === i ? 'selected' : '') + '"><input type="radio" name="answer" value="' + i + '" ' + (Number(saved) === i ? 'checked' : '') + '>' +
          '<span class="opt-key">' + String.fromCharCode(65 + i) + '</span><span>' + esc(o) + '</span></label>';
      }).join('') + '</div>';
    }
    if (p.type === 'judge') {
      return '<div class="options two no-copy">' +
        ['正确', '错误'].map(function (t, i) {
          var v = i === 0 ? 'true' : 'false';
          return '<label class="option ' + (String(saved) === v ? 'selected' : '') + '"><input type="radio" name="answer" value="' + v + '" ' + (String(saved) === v ? 'checked' : '') + '>' +
            '<span class="opt-key">' + (i ? '✗' : '✓') + '</span><span>' + t + '</span></label>';
        }).join('') + '</div>';
    }
    if (p.type === 'output') {
      return '<label class="field-label">输出' + (String(key).indexOf('\n') >= 0 ? '（多行）' : '') + '</label>' +
        '<textarea class="answer-input" id="answer-text" rows="3" placeholder="程序输出">' + esc(saved) + '</textarea>';
    }
    if (p.type === 'fill') {
      return '<label class="field-label">填空</label>' +
        '<input class="answer-input one-line" id="answer-text" value="' + esc(saved) + '" autocomplete="off">';
    }
    return '';
  }

  function sampleInput(p) {
    var s = String(p.snippet || '');
    var m = s.match(/输入[：:]\s*([\s\S]*?)\s*\n\s*输出[：:]/);
    return m ? m[1].trim() : '';
  }

  function editorArea(p) {
    var r = rec(p.id);
    var draft = null;
    try { draft = localStorage.getItem('oj_draft_' + p.id); } catch (e) {}
    var base = (editorState.problemId === p.id) ? editorState.code : (r && r.lastCode || p.starter || '# 在这里写你的 Python 代码\n');
    var code = (draft !== null && draft !== '') ? draft : base;
    return '<div class="editor-wrap" id="editor-wrap">' +
      '<div class="editor-toolbar"><span class="editor-title">main.py</span>' +
      '<span class="editor-status" id="editor-status">行 1，列 1</span>' +
      '<button class="mini-btn" data-act="font-minus" title="缩小字号">A−</button>' +
      '<button class="mini-btn" data-act="font-plus" title="放大字号">A+</button>' +
      '<button class="mini-btn" data-act="editor-full" title="全屏编辑">⛶</button>' +
      '<button class="mini-btn" data-act="reset-code">模板</button>' +
      '<button class="mini-btn" data-act="self-run">自测</button></div>' +
      '<div class="editor"><div class="gutter" id="gutter"></div>' +
      '<textarea id="code-editor" spellcheck="false" autocomplete="off" autocapitalize="off">' + esc(code) + '</textarea></div>' +
      '<div class="self-run-box" id="self-run-box" hidden>' +
      '<div class="srt-head"><b>自测</b>' +
      '<button class="mini-btn" data-act="close-run">收起</button></div>' +
      '<label class="field-label">输入' + (sampleInput(p) ? '（示例：' + esc(sampleInput(p).replace(/\n/g, ' ')) + '）' : '') + '</label><textarea id="run-input" rows="2" placeholder="' + esc(sampleInput(p) || '按题目要求输入') + '"></textarea>' +
      '<div class="srt-actions"><button class="btn small primary" data-act="do-run">运行</button></div>' +
      '<div id="run-output" class="run-output"></div></div>' +
      '</div>';
  }

  function renderProblem(id) {
    var p = problemById(id);
    if (!p) return shell('home', '<div class="empty"><a href="#/home">返回</a></div>');
    if (!advUnlocked(p)) {
      return shell('home', '<div class="crumb"><a href="#/home">课程</a> / <a href="#/week/' + p.week + '">第 ' + p.week + ' 周</a> / ' + esc(p.title) + '</div>' +
        '<div class="empty"><p>完成上一道进阶挑战后解锁。</p><p><a class="btn ghost" href="#/week/' + p.week + '">返回本周</a></p></div>');
    }
    var r = rec(p.id);
    var left = '<div class="crumb"><a href="#/home">课程</a> / <a href="#/week/' + p.week + '">第 ' + p.week + ' 周</a> / ' + esc(p.title) + '</div>' +
      '<div class="problem-card"><div class="pc-head"><span class="tag">' + typeName(p.type) + '</span>' +
      (p.adv ? '<span class="tag adv-tag">进阶</span>' : '') + '<span class="tag">' + p.points + ' 分</span>' + (isSolved(p.id) ? '<span class="tag ok-tag">已通过</span>' : (r ? '<span class="tag warn-tag">' + r.tries + ' 次</span>' : '')) + '</div>' +
      '<h1>' + esc(p.title) + '</h1><div class="pc-desc no-copy">' + mdInline(p.desc) + '</div>' +
      (p.snippet ? '<pre class="code-block no-copy">' + hl(p.snippet) + '</pre>' : '') +
      (p.type === 'code' ? '<div class="tips">在线判题使用 Python 3：用 <code>input()</code> 读入，用 <code>print()</code> 输出。</div>' : '') +
      '</div>';
    var right = '<div class="answer-card">' +
      (p.type === 'code' ? editorArea(p) : '<div class="objective-area">' + answerArea(p) + '</div>') +
      '<div class="submit-row"><button class="btn primary big" data-act="submit" data-pid="' + esc(p.id) + '">提交</button>' +
      '<span class="muted small" id="judging-hint"></span></div>' +
      '<div id="result-area"></div>' +
      (r ? '<div class="last-record">上次 ' + statusName(r.bestStatus || r.status) + ' · ' + (r.bestScore || r.score) + '/' + p.points + '</div>' : '') +
      '</div>';
    var nav = '<div class="problem-nav">' + (function () {
      var idx = allProblems.findIndex(function (x) { return x.id === p.id; });
      var prev = allProblems[idx - 1], next = allProblems[idx + 1];
      return (prev ? '<a class="btn ghost small" href="#/problem/' + prev.id + '">上一题</a>' : '') +
        (next ? '<a class="btn ghost small" href="#/problem/' + next.id + '">下一题</a>' : '') +
        '<a class="btn ghost small" href="#/week/' + p.week + '">本周</a>';
    })() + '</div>';
    return shell('home', '<div class="problem-layout"><div class="pl-left">' + left + '</div><div class="pl-right">' + right + nav + '</div></div>');
  }

  /* ---------- 结果面板 ---------- */
  function resultPanel(p, res) {
    var cls = res.status === 'AC' ? 'ac' : 'bad';
    var html = '<div class="result-panel ' + cls + '"><div class="rp-head">' +
      '<span class="rp-badge">' + res.status + '</span><b>' + statusName(res.status) + '</b>' +
      '<span class="rp-score">' + res.score + ' / ' + p.points + ' 分</span></div>';
    // 期中 / 期末测评：默认只给分数，不给答案和讲评，保证测评结果真实
    var hideFeedback = p.exam && !Store.settings.examShowFeedback;
    if (hideFeedback) {
      html += '<div class="exam-notice">测评模式</div></div>';
      return html;
    }

    if (res.details && res.details.length) {
      html += '<div class="test-head">测试点 <b>' + res.passed + '/' + res.total + '</b></div><div class="test-list">';
      res.details.forEach(function (d) {
        html += '<div class="test-item ' + (d.pass ? 'pass' : 'fail') + '" data-act="toggle-test" data-i="' + d.index + '">' +
          '<span class="ti-dot"></span><span>#' + d.index + '</span><span class="ti-status">' + d.status + '</span>' +
          (d.error ? '<span class="ti-err">' + esc(d.error) + '</span>' : '') + '<span class="ti-more">详情</span></div>' +
          '<div class="test-detail" id="td-' + d.index + '" hidden>' +
          (d.input ? '<div><b>输入</b><pre>' + esc(d.input) + '</pre></div>' : '') +
          (Store.settings.showExpected ? '<div><b>期望输出</b><pre>' + esc(d.expected) + '</pre></div>' : '') +
          '<div><b>你的输出</b><pre>' + esc(d.actual || '（无输出）') + '</pre></div></div>';
      });
      html += '</div>';
    } else if (Store.settings.showExpected && res.expected !== undefined) {
      html += '<div class="expected-line">答案 <code>' + esc(String(res.expected).replace(/\n/g, ' / ')) + '</code></div>';
    }
    if (res.error) html += '<div class="err-box">' + esc(res.error) + '</div>';
    var ana = window.OJAnswers.get(p.id).analysis;
    if (ana && Store.settings.showAnalysis && (res.status === 'AC' || res.showAnalysisAnyway)) {
      html += '<div class="analysis"><b>讲评</b><p>' + mdInline(ana) + '</p></div>';
    }
    html += '</div>';
    return html;
  }

  /* ---------- 我的成绩 ---------- */
  function renderProgress() {
    var s = Store.current(), pg = Store.progress(s);
    var wrong = allProblems.filter(function (p) { var r = s.submissions[p.id]; return r && (r.bestScore || r.score) < p.points; });
    var bars = pg.byWeek.map(function (w) {
      var pct = w.max ? Math.round(w.score / w.max * 100) : 0;
      return '<div class="stat-row"><a href="#/week/' + w.week + '" class="sr-name">W' + String(w.week).padStart(2, '0') + ' ' + esc(w.title) + (w.exam ? ' <span class="tag exam-tag">测评</span>' : '') + '</a>' +
        '<div class="sr-bar"><i style="width:' + pct + '%"></i></div><span class="sr-val">' + w.score + '/' + w.max + '</span></div>';
    }).join('');
    var body = '<div class="crumb"><a href="#/home">课程</a> / 我的成绩</div>' +
      '<h1 class="page-title">我的成绩</h1>' +
      '<div class="stat-cards"><div class="stat-card"><b>' + pg.score + '</b><span>累计得分 / ' + pg.max + '</span></div>' +
      '<div class="stat-card"><b>' + pg.solved + '</b><span>通过题目 / ' + pg.total + '</span></div>' +
      '<div class="stat-card"><b>' + Math.round(pg.score / pg.max * 100) + '%</b><span>学期完成度</span></div>' +
      '<div class="stat-card"><b>' + pg.tried + '</b><span>已尝试题目</span></div></div>' +
      '<section class="section"><div class="section-head"><h2>每周得分</h2></div><div class="stat-list">' + bars + '</div></section>' +
      '<section class="section"><div class="section-head"><h2>未满分</h2><span class="muted">' + wrong.length + ' 题</span></div>' +
      (wrong.length ? '<div class="prob-list">' + wrong.map(function (p) {
        return '<a class="prob-row" href="#/problem/' + p.id + '"><span class="pr-status try">·</span><span class="pr-main"><b>' + esc(p.title) + '</b><small>第 ' + p.week + ' 周 · ' + typeName(p.type) + '</small></span><span class="pr-score">' + scoreOf(p.id) + '/' + p.points + '</span></a>';
      }).join('') + '</div>' : '<div class="empty">暂无</div>') + '</section>';
    return shell('progress', body);
  }

  /* ---------- 排行榜（只看本班） ---------- */
  function renderBoard() {
    var me = Store.current();
    var myKey = me ? classGroupKey(me.klass) : null;
    var rows = Store.leaderboard().filter(function (r) { return classGroupKey(r.klass) === myKey; });
    var body = '<div class="crumb"><a href="#/home">课程</a> / 排行榜</div>' +
      '<h1 class="page-title">本班排行</h1>' +
      '<div class="table-wrap"><table class="table"><thead><tr><th>名次</th><th>姓名</th><th>班级</th><th>通过</th><th>得分</th><th>最近</th></tr></thead><tbody>' +
      (rows.length ? rows.map(function (r, i) {
        return '<tr><td class="rank">' + (i + 1) + '</td><td><b>' + esc(r.name) + '</b>' + (r.id === Store.data.currentId ? '<span class="tag">我</span>' : '') + '</td>' +
          '<td>' + esc(Store.classLabel(r.klass)) + '</td><td>' + r.solved + '</td><td><b>' + r.score + '</b></td><td class="muted small">' + (r.lastAt ? new Date(r.lastAt).toLocaleString('zh-CN') : '—') + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="empty">暂无成绩</td></tr>') +
      '</tbody></table></div>';
    return shell('board', body);
  }

  /* ---------- 教师端 ---------- */
  function renderTeacher() {
    if (!teacherUnlocked) {
      return shell('teacher', '<div class="crumb"><a href="#/home">课程</a> / 教师端</div>' +
        '<div class="login-card"><h1>教师端</h1>' +
        '<form id="teacher-login"><label>密码<input type="password" name="pwd" required autocomplete="off" placeholder="请输入教师密码"></label>' +
        '<button class="btn primary big" type="submit">进入</button></form></div>');
    }
    var rows = Store.leaderboard();
    var allRows = rows;
    // 班级筛选（年级 + 班号分组，提取不到班号的归「其他」）
    var classGroups = {};
    allRows.forEach(function (r) {
      var k = classGroupKey(r.klass);
      (classGroups[k] = classGroups[k] || []).push(r);
    });
    if (teacherClassFilter !== '' && !classGroups[teacherClassFilter]) teacherClassFilter = '';
    if (teacherClassFilter !== '') rows = classGroups[teacherClassFilter];
    // 排序：学号（先按班号再按学号）或完成度（基础题1分+进阶题2分，权重不显示）
    var dirMul = teacherSort.dir === 'asc' ? 1 : -1;
    rows = rows.slice().sort(function (a, b) {
      if (teacherSort.key === 'no') {
        var ga = a.grade || '', gb = b.grade || '';
        var ca = a.cn === null || a.cn === undefined ? 9999 : a.cn;
        var cb = b.cn === null || b.cn === undefined ? 9999 : b.cn;
        var na = a.no === null || a.no === undefined ? 9999 : a.no;
        var nb = b.no === null || b.no === undefined ? 9999 : b.no;
        return dirMul * (ga.localeCompare(gb, 'zh') || ca - cb || na - nb) || a.name.localeCompare(b.name, 'zh');
      }
      return dirMul * ((a.completion || 0) - (b.completion || 0)) || (b.solved || 0) - (a.solved || 0) || a.name.localeCompare(b.name, 'zh');
    });
    // 为每个学生附加逐周完成情况（W01–W16）
    var stuById = {};
    Store.visibleStudents().forEach(function (s) { stuById[s.id] = s; });
    rows.forEach(function (r) {
      var s = stuById[r.id];
      r.byWeek = s ? Store.progress(s).byWeek : [];
    });
    var total = rows.length;
    var allTotal = allRows.length;
    var avg = total ? Math.round(rows.reduce(function (a, r) { return a + r.score; }, 0) / total) : 0;
    var arrow = teacherSort.dir === 'asc' ? ' ↑' : ' ↓';
    function th(key, label, tip) {
      var on = teacherSort.key === key;
      return '<th data-act="tsort" data-key="' + key + '" class="sortable' + (on ? ' on' : '') + '" title="' + (tip || (key === 'no' ? '按班级、学号排序' : '点击排序')) + '">' + label + (on ? arrow : '') + '</th>';
    }
    var statIds = {};
    rows.forEach(function (r) { statIds[r.id] = true; });
    var weekStat = allWeeks.map(function (w) {
      var done = 0, full = 0;
      Store.visibleStudents().forEach(function (s) {
        if (!statIds[s.id]) return;
        var sc = w.problems.reduce(function (a, p) { var r = s.submissions[p.id]; return a + (r ? (r.bestScore || r.score) : 0); }, 0);
        var mx = w.problems.reduce(function (a, p) { return a + p.points; }, 0);
        if (sc > 0) done++; if (sc >= mx) full++;
      });
      return { w: w, done: done, full: full };
    });
    var body = '<div class="crumb"><a href="#/home">课程</a> / 教师端</div>' +
      '<h1 class="page-title">教师端 <span class="tag"' +
      (cloudState === 'error' ? ' title="' + esc(cloudError) + '"' : '') + '>' +
      (cloudState === 'ok' ? '云端' : cloudState === 'syncing' ? '同步中' : cloudState === 'error' ? '同步失败：' + esc(cloudError) : '本机') + '</span></h1>' +
      (cloudState === 'ok' && cloudAt ? '<p class="muted small">上次同步：' + new Date(cloudAt).toLocaleTimeString('zh-CN') + '</p>' : '') +
      '<div class="stat-cards"><div class="stat-card"><b>' + total + '</b><span>学生</span></div>' +
      '<div class="stat-card"><b>' + avg + '</b><span>平均分 / ' + DATA.meta.totalPoints + '</span></div>' +
      '<div class="stat-card"><b>' + rows.filter(function (r) { return r.solved > 0; }).length + '</b><span>有提交</span></div>' +
      '<div class="stat-card"><b>' + DATA.meta.totalProblems + '</b><span>题目</span></div></div>' +
      '<section class="section"><div class="section-head"><h2>成绩报表</h2><div class="btn-row">' +
      '<select id="teacher-class" class="switch-select" title="按班级筛选">' +
      '<option value="">全部班级 · ' + allTotal + ' 人</option>' +
      Object.keys(classGroups).sort(groupKeyCompare).map(function (k) {
        return '<option value="' + esc(k) + '"' + (teacherClassFilter === k ? ' selected' : '') + '>' +
          esc(classGroupLabel(classGroups[k][0].klass)) + ' · ' + classGroups[k].length + ' 人</option>';
      }).join('') + '</select>' +
      '<button class="btn small" data-act="export-summary">导出汇总</button>' +
      '<button class="btn small" data-act="export-detail">导出明细</button>' +
      '<button class="btn small" data-act="import-detail" title="可一次选择多个 CSV">导入合并</button>' +
      '<button class="btn small" data-act="cloud-refresh">刷新</button>' +
      '<button class="btn small" data-act="cloud-full" title="清空同步记录，重新拉取全部成绩">全量同步</button>' +
      '<input type="file" id="import-file" accept=".csv,text/csv" multiple hidden></div></div>' +
      '<div class="table-wrap"><table class="table"><thead><tr><th>姓名</th><th>班级</th>' + th('no', '学号') +
      th('completion', '完成度', '点击按完成度排序：某周基础任务全完成记1，某周进阶任务全完成记2；黑=全完成，灰=基础完成，浅灰=部分，空=未做，E=测评').replace('class="sortable', 'class="week-th sortable') +
      '<th>最近提交</th></tr></thead><tbody>' +
      (rows.length ? rows.map(function (r) {
        var cells = (r.byWeek || []).map(function (w) {
          var basicAll = w.basicMax > 0 && w.basicScore >= w.basicMax;
          var cls = w.score >= w.max && w.max > 0 ? 'wk-full' : (basicAll ? 'wk-basic' : (w.score > 0 ? 'wk-part' : 'wk-none'));
          var tip = '第' + w.week + '周 ' + esc(w.title) + '：' + w.score + '/' + w.max + ' 分' +
            (w.basicTotal ? '；基础 ' + w.basicDone + '/' + w.basicTotal + (basicAll ? '（已完成）' : '') : '') + (w.exam ? '（测评）' : '');
          return '<span class="wk ' + cls + '" title="' + tip + '">' + (w.exam ? 'E' : w.week) + '</span>';
        }).join('');
        return '<tr><td><b>' + esc(r.name) + '</b></td><td>' + esc(Store.classLabel(r.klass)) + '</td><td>' + (r.no === null || r.no === undefined ? '—' : r.no) + '</td>' +
          '<td><div class="week-cells">' + (cells || '<span class="muted small">—</span>') + '</div></td>' +
          '<td class="muted small">' + (r.lastAt ? new Date(r.lastAt).toLocaleString('zh-CN') : '—') + '</td></tr>';
      }).join('') : '<tr><td colspan="5" class="empty">暂无数据</td></tr>') + '</tbody></table></div></section>' +
      '<section class="section"><div class="section-head"><h2>各周完成情况</h2><span class="muted small">做过 / 全对</span></div>' +
      '<div class="stat-list">' + weekStat.map(function (x) {
        return '<div class="stat-row"><span class="sr-name">W' + String(x.w.id).padStart(2, '0') + ' ' + esc(x.w.title) + (x.w.exam ? ' <span class="tag exam-tag">测评</span>' : '') + '</span>' +
          '<div class="sr-bar"><i style="width:' + (total ? Math.min(100, Math.round(x.done / total * 100)) : 0) + '%"></i></div>' +
          '<span class="sr-val">' + x.done + ' / ' + x.full + ' 人</span></div>';
      }).join('') + '</div></section>' +
      '<section class="section"><div class="section-head"><h2>课程设置</h2></div>' +
      '<form id="settings-form" class="settings"><label>网站名称<input name="siteTitle" value="' + esc(Store.settings.siteTitle) + '"></label>' +
      '<label>修改密码<input type="password" name="teacherPassword" placeholder="留空则不修改" autocomplete="new-password"></label>' +
      '<div class="checks"><label><input type="checkbox" name="showAnalysis" ' + (Store.settings.showAnalysis ? 'checked' : '') + '> 显示讲评</label>' +
      '<label><input type="checkbox" name="showExpected" ' + (Store.settings.showExpected ? 'checked' : '') + '> 显示期望输出</label>' +
      '<label><input type="checkbox" name="sequentialUnlock" ' + (Store.settings.sequentialUnlock ? 'checked' : '') + '> 按周顺序解锁</label>' +
      '<label><input type="checkbox" name="examShowFeedback" ' + (Store.settings.examShowFeedback ? 'checked' : '') + '> 测评显示详细反馈</label></div>' +
      '<button class="btn primary" type="submit">保存</button></form>' +
      '<div class="danger-zone"><div><b>从云端重建成绩</b><div class="muted small">清除本机缓存的 ' + Store.data.students.length + ' 人，只保留云端实际提交；教师设置不变。</div></div>' +
      '<button class="btn small" data-act="rebuild-cloud">重建</button></div>' +
      '<div class="danger-zone"><div><b>清空全部本机数据</b><div class="muted small">含教师设置，密码将恢复默认。</div></div>' +
      '<button class="btn danger" data-act="reset">清空</button></div></section>';
    return shell('teacher', body);
  }

  /* ---------- 渲染入口 ---------- */
  function render() {
    if (!Store.current() && !teacherMode) { renderIdentity(); return; }
    closeModal();
    var r = route();
    if (teacherMode) r = { page: 'teacher', arg: '' };
    else if (r.page === 'teacher') r = { page: 'home', arg: '' }; // 学生端不提供教师入口，直连路由也回到课程
    var html = '';
    if (r.page === 'week') html = renderWeek(r.arg);
    else if (r.page === 'problem') html = renderProblem(r.arg);
    else if (r.page === 'progress') html = renderProgress();
    else if (r.page === 'board') html = renderBoard();
    else if (r.page === 'teacher') html = renderTeacher();
    else html = renderHome();
    app.innerHTML = html;
    if (r.page === 'problem') initEditor(problemById(r.arg));
    window.scrollTo(0, 0);
  }

  /* ---------- 编辑器交互 ---------- */
  function initEditor(p) {
    if (!p || p.type !== 'code') return;
    var ta = document.getElementById('code-editor'), gutter = document.getElementById('gutter');
    var status = document.getElementById('editor-status');
    if (!ta) return;
    editorState.problemId = p.id;
    editorState.code = ta.value;
    // 字号（0=默认 13px），全站记忆
    var fs = parseInt(Store.settings.editorFontSize, 10);
    if (isNaN(fs)) fs = 13;
    applyFont(fs);
    function applyFont(size) {
      fs = Math.max(11, Math.min(20, size));
      ta.style.fontSize = fs + 'px';
      if (gutter) gutter.style.fontSize = fs + 'px';
    }
    window.__ojEditorFont = function (delta) {
      applyFont(fs + delta);
      Store.settings.editorFontSize = fs; Store.save();
    };
    function cursorInfo() {
      var pos = ta.selectionStart;
      var before = ta.value.slice(0, pos);
      var line = before.split('\n').length;
      var col = pos - before.lastIndexOf('\n');
      if (status) status.textContent = '行 ' + line + '，列 ' + col + ' · ' + ta.value.length + ' 字符';
    }
    function syncGutter() {
      var n = ta.value.split('\n').length;
      if (gutter) {
        gutter.innerHTML = Array.from({ length: n }, function (_, i) { return i + 1; }).join('\n');
        gutter.scrollTop = ta.scrollTop;
      }
      cursorInfo();
    }
    function changed() {
      editorState.code = ta.value;
      // 草稿按题目自动保存到本机，防止刷新/误关丢代码
      try { localStorage.setItem('oj_draft_' + p.id, ta.value); } catch (e) {}
      syncGutter();
    }
    syncGutter();
    ta.addEventListener('input', changed);
    ta.addEventListener('scroll', function () { if (gutter) gutter.scrollTop = ta.scrollTop; });
    ta.addEventListener('click', cursorInfo);
    ta.addEventListener('keyup', cursorInfo);
    // 行缩进工具
    function indentBlock(delta) {
      var st = ta.selectionStart, en = ta.selectionEnd;
      var lineStart = ta.value.lastIndexOf('\n', st - 1) + 1;
      var lineEnd = ta.value.indexOf('\n', en);
      if (lineEnd === -1) lineEnd = ta.value.length;
      var block = ta.value.slice(lineStart, lineEnd);
      var lines = block.split('\n');
      if (delta > 0) {
        lines = lines.map(function (l) { return '    ' + l; });
      } else {
        lines = lines.map(function (l) { return l.replace(/^ {1,4}/, ''); });
      }
      var repl = lines.join('\n');
      ta.value = ta.value.slice(0, lineStart) + repl + ta.value.slice(lineEnd);
      ta.selectionStart = lineStart; ta.selectionEnd = lineStart + repl.length;
      changed();
    }
    // 成对符号（Python 常用括号与引号）
    var PAIR = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
    var CLOSE = { ')': '(', ']': '[', '}': '{' };
    ta.addEventListener('keydown', function (e) {
      var st = ta.selectionStart, en = ta.selectionEnd;
      // Ctrl+Enter 提交（保持原行为）
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSubmit(p.id); return; }
      // Shift+Tab 反缩进
      if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); indentBlock(-1); return; }
      // Tab 缩进：多行选中时整块缩进
      if (e.key === 'Tab') {
        e.preventDefault();
        if (st !== en) { indentBlock(1); return; }
        ta.value = ta.value.slice(0, st) + '    ' + ta.value.slice(en);
        ta.selectionStart = ta.selectionEnd = st + 4;
        changed();
        return;
      }
      // 成对符号自动补全（光标无选中时）
      if (PAIR[e.key] && st === en) {
        e.preventDefault();
        var close = PAIR[e.key];
        ta.value = ta.value.slice(0, st) + e.key + close + ta.value.slice(en);
        ta.selectionStart = ta.selectionEnd = st + 1;
        changed();
        return;
      }
      // 选中文本时用符号包裹
      if (PAIR[e.key] && st !== en && (e.key === '(' || e.key === '"' || e.key === "'")) {
        e.preventDefault();
        var sel = ta.value.slice(st, en), c = PAIR[e.key];
        ta.value = ta.value.slice(0, st) + e.key + sel + c + ta.value.slice(en);
        ta.selectionStart = st + 1; ta.selectionEnd = en + 1;
        changed();
        return;
      }
      // 退格：光标在空的成对符号中间时，成对删除
      if (e.key === 'Backspace' && st === en && st > 0) {
        var prev = ta.value[st - 1], next = ta.value[st];
        if (CLOSE[next] === prev || (prev === next && (prev === '"' || prev === "'"))) {
          e.preventDefault();
          ta.value = ta.value.slice(0, st - 1) + ta.value.slice(st + 1);
          ta.selectionStart = ta.selectionEnd = st - 1;
          changed();
          return;
        }
      }
      // 智能回车：继承上一行缩进，行尾是冒号时多缩进一级（Python 块结构）
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
        var ls = ta.value.lastIndexOf('\n', st - 1) + 1;
        var line = ta.value.slice(ls, st);
        var indent = (line.match(/^\s*/) || [''])[0];
        if (/:\s*$/.test(line)) indent += '    ';
        e.preventDefault();
        ta.value = ta.value.slice(0, st) + '\n' + indent + ta.value.slice(en);
        ta.selectionStart = ta.selectionEnd = st + 1 + indent.length;
        changed();
        return;
      }
    });
    // 选中单选项高亮由全局 change 委托处理，避免旧选中态残留
  }

  function getAnswer(p) {
    if (p.type === 'choice' || p.type === 'judge') {
      var c = document.querySelector('input[name="answer"]:checked');
      return c ? c.value : null;
    }
    var t = document.getElementById('answer-text');
    return t ? t.value : '';
  }

  /* ---------- 云端同步（不可用时完全静默） ---------- */
  function snapshot(pid) {
    var s = Store.current(), r = s && s.submissions[pid];
    if (!s || !r) return null;
    return {
      name: s.name, klass: s.klass, pid: pid,
      status: r.bestStatus || r.status || '',
      score: r.bestScore || r.score || 0,
      maxScore: r.maxScore || 0,
      tries: r.tries || 1,
      machineId: Store.machineId,
      at: r.lastAt || Date.now()
    };
  }

  function flushPending() {
    if (!cloudOK || !Store.pending().length) return;
    var list = Store.pending().slice();
    Promise.all(list.map(function (rec) {
      return Cloud.push(rec).then(function (r) { return r.ok ? rec._id : null; });
    })).then(function (done) { Store.dropPending(done.filter(Boolean)); });
  }

  function restoreMine(name, klass) {
    if (!cloudOK) return;
    Cloud.pullMine(name, klass).then(function (r) {
      if (!r.ok || !r.rows.length) return;
      Store.mergeCloudRows(r.rows);
      if (location.hash.indexOf('#/problem/') !== 0) render();
    });
  }

  function syncClass(forceFull) {
    if (!cloudOK) { cloudState = 'off'; render(); return; }
    if (cloudState === 'syncing') return;
    cloudState = 'syncing'; render();
    var since = forceFull ? '' : getCursor();
    Cloud.pullAll(since).then(function (r) {
      if (!r.ok) { cloudState = 'error'; cloudError = r.reason || '未知错误'; render(); return; }
      Store.mergeCloudRows(r.rows);
      if (forceFull && !(r.rows || []).length) toast('云端暂无成绩记录', 'warn');
      var next = since;
      (r.rows || []).forEach(function (row) {
        if (row.submitted_at && (!next || String(row.submitted_at) > next)) next = String(row.submitted_at);
      });
      if (next) setCursor(next);
      cloudState = 'ok'; cloudAt = Date.now(); cloudError = '';
      render();
    });
  }

  var CURSOR_KEY = 'oj_cloud_cursor_v1';
  function getCursor() { try { return localStorage.getItem(CURSOR_KEY) || ''; } catch (e) { return ''; } }
  function setCursor(t) { try { localStorage.setItem(CURSOR_KEY, t); } catch (e) {} }

  /* ---------- 提交判题 ---------- */
  async function doSubmit(pid) {
    var p = problemById(pid);
    if (!p) return;
    var hint = document.getElementById('judging-hint'), area = document.getElementById('result-area');
    var btn = document.querySelector('[data-act="submit"]');
    var answer, code = '';
    if (p.type === 'code') {
      var ta = document.getElementById('code-editor');
      code = ta ? ta.value : '';
      editorState.code = code;
      if (!code.trim()) { toast('请先写代码', 'warn'); return; }
    } else {
      answer = getAnswer(p);
      if (answer === null || String(answer).trim() === '') { toast('请先作答', 'warn'); return; }
    }
    if (btn) btn.disabled = true;
    if (hint) hint.textContent = p.type === 'code' ? '运行中…' : '批改中…';

    var res;
    try {
      if (p.type === 'code') {
        res = await Judge.judgeCode(p, code);
        res.maxScore = p.points;
      } else {
        var chk = Judge.checkAnswer(p, answer);
        res = { status: chk.pass ? 'AC' : 'WA', score: chk.pass ? p.points : 0, maxScore: p.points, expected: chk.expected, showAnalysisAnyway: true };
      }
    } catch (e) {
      res = { status: 'RE', score: 0, maxScore: p.points, error: '判题出错：' + String(e.message || e) };
    }
    Store.submit(pid, res, { code: code, answer: answer });
    // 提交后以 lastCode 为准，清掉草稿避免下次打开显示旧草稿
    if (p.type === 'code') { try { localStorage.removeItem('oj_draft_' + pid); } catch (e) {} }
    var snap = snapshot(pid);
    if (snap) {
      var qid = Store.queuePush(snap);
      if (cloudOK) Cloud.push(snap).then(function (r) { if (r.ok) Store.dropPending([qid]); });
    }
    if (area) area.innerHTML = resultPanel(p, res);
    if (hint) hint.textContent = '';
    if (btn) btn.disabled = false;
    toast(res.status === 'AC' ? '通过 +' + res.score + ' 分' : statusName(res.status), res.status === 'AC' ? 'ok' : 'warn');
  }

  /* ---------- 自测运行 ---------- */
  async function selfRun(pid) {
    var p = problemById(pid), box = document.getElementById('self-run-box'), out = document.getElementById('run-output');
    var ta = document.getElementById('code-editor');
    if (!ta || !ta.value.trim()) { toast('请先写代码', 'warn'); return; }
    if (box) box.hidden = false;
    if (out) out.innerHTML = '<span class="muted">运行中…</span>';
    var input = document.getElementById('run-input').value;
    var r = await Judge.runCode(ta.value, input, 3000);
    if (out) out.innerHTML = r.status === 'OK'
      ? '<div class="run-ok"><b>输出</b><pre>' + esc(r.output || '（无输出）') + '</pre></div>'
      : '<div class="run-err"><b>' + statusName(r.status) + '</b><pre>' + esc(r.error || '') + '</pre></div>';
  }

  /* ---------- 事件委托 ---------- */
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.id === 'identity-form') {
      e.preventDefault();
      var fd = new FormData(f), name = String(fd.get('name') || '').trim();
      if (!name) return;
      var klass, no;
      var grade = String(fd.get('grade') || Store.defaultGrade);
      var cNo = parseInt(fd.get('klassNo'), 10);
      no = parseInt(fd.get('no'), 10);
      if (isNaN(cNo) || isNaN(no)) return;
      // 教师账号：不写入学生名单，仍须通过教师端密码校验
      if (isTeacherAccount(name, cNo, no)) {
        teacherMode = true; teacherUnlocked = false;
        Store.data.currentId = null; Store.save();
        go('teacher'); render();
        return;
      }
      if (name === TEACHER_LOGIN.name) { toast('请使用本人姓名登录', 'warn'); return; }
      // 固定的学生视角测试账号：不走名单校验、不需要教师密码
      if (isTestAccount(name, cNo, no)) {
        teacherMode = false;
        klass = grade + '(0)班 ' + no + '号';
        Store.ensureStudent(name, klass, no);
        go('home'); render(); toast('已进入测试学生视角', 'ok');
        restoreMine(name, klass); flushPending();
        return;
      }
      if (!cNo) return;
      // 免白名单年级（如花石2029级）：任意姓名 + 班号 + 学号均可进入，不校验名单
      // 其余年级：年级 + 姓名 + 班级 + 学号 必须同时命中名单
      if (!Store.isOpenGrade(grade) && !rosterFind(name, grade, cNo, no)) { toast('名单中查无此人，请核对年级、姓名、班级、学号', 'warn'); return; }
      klass = Store.makeKlass(grade, cNo, no);
      teacherMode = false;
      Store.ensureStudent(name, klass, no); render(); toast('欢迎，' + name, 'ok');
      restoreMine(name, klass); flushPending();
    } else if (f.id === 'teacher-login') {
      e.preventDefault();
      var pwd = new FormData(f).get('pwd');
      if (pwdMatch(pwd, Store.settings.teacherPassword)) {
        if (!/^[0-9a-f]{8}$/.test(String(Store.settings.teacherPassword))) {
          Store.settings.teacherPassword = hashPwd(pwd); Store.save();
        }
        teacherUnlocked = true; syncClass();
      } else toast('密码不对', 'warn');
    } else if (f.id === 'settings-form') {
      e.preventDefault();
      var d = new FormData(f);
      Store.settings.siteTitle = String(d.get('siteTitle') || Store.settings.siteTitle);
      Store.settings.school = String(d.get('school') || Store.settings.school);
      var newPwd = String(d.get('teacherPassword') || '');
      if (newPwd) Store.settings.teacherPassword = hashPwd(newPwd);
      Store.settings.showAnalysis = !!d.get('showAnalysis');
      Store.settings.showExpected = !!d.get('showExpected');
      Store.settings.sequentialUnlock = !!d.get('sequentialUnlock');
      Store.settings.examShowFeedback = !!d.get('examShowFeedback');
      Store.save(); toast('设置已保存', 'ok'); render();
    }
  });

  document.addEventListener('click', async function (e) {
    var t = e.target.closest('[data-act]');
    if (!t) return;
    var act = t.dataset.act;
    if (act === 'identity') {
      if (!teacherUnlocked) return;
      Store.data.currentId = null; Store.save();
      if (teacherMode) renderIdentity(); else render();
    }
    else if (act === 'logout') {
      if (confirm('退出登录？本机成绩会保留，下次用相同姓名班级进入即可继续。')) {
        teacherMode = false; Store.data.currentId = null; Store.save(); render();
      }
    }
    else if (act === 'teacher-logout') {
      teacherMode = false; teacherUnlocked = false;
      Store.data.currentId = null; Store.save(); go('home'); render();
    }
    else if (act === 'switch') { if (!teacherUnlocked) return; Store.switchStudent(t.dataset.id); teacherMode = false; render(); }
    else if (act === 'locked') { toast('上一周达 60% 解锁', 'warn'); }
    else if (act === 'adv-locked') { toast('完成上一道进阶题后解锁', 'warn'); }
    else if (act === 'submit') { await doSubmit(t.dataset.pid); }
    else if (act === 'reset-code') {
      var p = problemById(route().arg), ta = document.getElementById('code-editor');
      if (p && ta) {
        if (confirm('恢复模板？当前代码会丢失。')) {
          ta.value = p.starter || ''; editorState.code = ta.value;
          ta.dispatchEvent(new Event('input'));
        }
      }
    } else if (act === 'font-plus') { if (window.__ojEditorFont) window.__ojEditorFont(1); }
    else if (act === 'font-minus') { if (window.__ojEditorFont) window.__ojEditorFont(-1); }
    else if (act === 'editor-full') {
      var wrap = document.getElementById('editor-wrap');
      if (wrap) {
        wrap.classList.toggle('fullscreen');
        document.body.style.overflow = wrap.classList.contains('fullscreen') ? 'hidden' : '';
        if (wrap.classList.contains('fullscreen')) { var eta = document.getElementById('code-editor'); if (eta) eta.focus(); }
      }
    }
    else if (act === 'self-run') { var box = document.getElementById('self-run-box'); if (box) box.hidden = false; }
    else if (act === 'close-run') { var b2 = document.getElementById('self-run-box'); if (b2) b2.hidden = true; }
    else if (act === 'do-run') { await selfRun(route().arg); }
    else if (act === 'toggle-test') {
      var d = document.getElementById('td-' + t.dataset.i); if (d) d.hidden = !d.hidden;
    } else if (act === 'export-summary') {
      download('成绩汇总.csv', Store.exportSummaryCSV()); toast('已导出', 'ok');
    } else if (act === 'export-detail') {
      download('成绩明细-' + Store.machineId + '-' + fileStamp() + '.csv', Store.exportDetailCSV()); toast('已导出明细', 'ok');
    } else if (act === 'import-detail') {
      var fi = document.getElementById('import-file'); if (fi) fi.click();
    } else if (act === 'cloud-refresh') {
      syncClass();
    } else if (act === 'cloud-full') {
      setCursor('');
      syncClass(true);
    } else if (act === 'tsort') {
      var key = t.dataset.key;
      if (teacherSort.key === key) teacherSort.dir = teacherSort.dir === 'asc' ? 'desc' : 'asc';
      else teacherSort = { key: key, dir: key === 'no' ? 'asc' : 'desc' };
      render();
    } else if (act === 'rebuild-cloud') {
      if (confirm('清除本机 ' + Store.data.students.length + ' 人的缓存，从云端重新拉取？未上传的待传提交会丢失，教师设置保留。')) {
        Store.resetStudents();
        cloudState = '';
        setCursor('');
        syncClass(true);
        toast('正在从云端全量重建…', 'ok');
      }
    } else if (act === 'reset') {
      if (confirm('清空全部成绩与身份？不可撤销。')) {
        if (confirm('确认清空？建议先导出备份。')) {
          Store.resetAll(); teacherMode = false; teacherUnlocked = false; go('home'); render(); toast('已清空本机数据', 'ok');
        }
      }
    }
  });

  document.addEventListener('change', function (e) {
    if (e.target && e.target.name === 'answer' && e.target.type === 'radio') {
      document.querySelectorAll('.option').forEach(function (o) { o.classList.remove('selected'); });
      var opt = e.target.closest('.option'); if (opt) opt.classList.add('selected');
      return;
    }
    if (e.target.id === 'teacher-class') {
      if (!teacherUnlocked) return;
      teacherClassFilter = e.target.value || '';
      render();
      return;
    }
    if (e.target.id === 'switch-class') {
      if (!teacherUnlocked) return;
      switchClassFilter = e.target.value || '';
      renderIdentity();
      var sel = document.getElementById('switch-class');
      if (sel) sel.value = switchClassFilter;
      return;
    }
    if (e.target.id !== 'import-file' || !e.target.files || !e.target.files.length) return;
    var input = e.target, files = Array.prototype.slice.call(input.files);
    var sum = { files: 0, added: 0, updated: 0, errors: [] };
    function next(i) {
      if (i >= files.length) {
        input.value = '';
        if (sum.errors.length) toast(sum.errors.length + ' 份未合并：' + sum.errors[0], 'warn');
        else toast('合并 ' + sum.files + ' 份：新增 ' + sum.added + ' 人，更新 ' + sum.updated + ' 条', 'ok');
        render();
        return;
      }
      var reader = new FileReader();
      reader.onload = function (ev) {
        try {
          var r = Store.importDetailCSV(String(ev.target.result));
          if (r.error) sum.errors.push(files[i].name + ' ' + r.error);
          else { sum.files++; sum.added += r.added; sum.updated += r.updated; }
        } catch (err) { sum.errors.push(files[i].name + ' 格式错误'); }
        next(i + 1);
      };
      reader.onerror = function () { sum.errors.push(files[i].name + ' 读取失败'); next(i + 1); };
      reader.readAsText(files[i], 'UTF-8');
    }
    next(0);
  });

  /* 题目内容禁止复制：拦截题干/样例代码/知识点/选项的复制、右键、拖选与长按。
     只拦 .no-copy 区域，且未命中可编辑元素（编辑区/答题框）时才阻止；
     这是课堂软锁，用于防止直接拷题问 AI，不能替代正式版权保护。 */
  (function () {
    function editable(el) {
      return !!(el && el.closest && el.closest('textarea, input, [contenteditable="true"]'));
    }
    function guarded(el) {
      return !!(el && el.closest && el.closest('.no-copy'));
    }
    ['copy', 'cut', 'contextmenu', 'selectstart', 'dragstart'].forEach(function (evt) {
      document.addEventListener(evt, function (e) {
        if (guarded(e.target) && !editable(e.target)) e.preventDefault();
      }, false);
    });
    // 键盘 Ctrl/Cmd + C / X：兜底拦截（selection 落在 no-copy 内时）；Esc 退出编辑器全屏
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var wrap = document.getElementById('editor-wrap');
        if (wrap && wrap.classList.contains('fullscreen')) {
          wrap.classList.remove('fullscreen'); document.body.style.overflow = '';
        }
        return;
      }
      var k = String(e.key || '').toLowerCase();
      if (!(e.ctrlKey || e.metaKey) || (k !== 'c' && k !== 'x')) return;
      var sel = window.getSelection && window.getSelection();
      if (sel && sel.anchorNode && guarded(sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentElement : sel.anchorNode)) {
        e.preventDefault();
      }
    });
  })();

  window.addEventListener('hashchange', render);
  render();
  var cur = Store.current();
  if (cur) restoreMine(cur.name, cur.klass);
  flushPending();
})();
