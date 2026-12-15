/* 本地数据层：学生身份、提交记录、成绩统计、CSV 导入导出 */
(function () {
  'use strict';
  var KEY = 'oj_data_v1';
  var meta = window.OJ_DATA.meta;
  var GRADES = ['初2029级', '初2028级', '初2027级', '高2029级', '高2028级', '高2027级', '花石2029级'];
  var DEFAULT_GRADE = '初2029级';
  // 免白名单年级：登录时不校验名单，任意「姓名 + 班号 + 学号」均可进入
  var OPEN_GRADES = { '花石2029级': 1 };
  function isOpenGrade(g) { return !!OPEN_GRADES[String(g || '').trim()]; }
  // 教师端隐藏名单：历史测试残留账号，不进成绩表/切班列表/统计。
  // 测试登录账号 测试/0/0 本身仍可登录学生视角，但其成绩记录不对外显示。
  var HIDDEN_NAMES = { '测试': 1, '小明': 1, '测试生': 1, '云测': 1, '云测2': 1 };
  function isHiddenName(n) { return !!HIDDEN_NAMES[String(n || '').trim()]; }
  // 云端历史数据用「初一(N)班 M号」表示初2029级；键名沿用该格式以兼容老成绩
  function normalizeKlass(s) { return String(s || '').replace(/^初一(?=\()/, '初2029级'); }
  function canonKlass(s) { return String(s || '').replace(/^初2029级(?=\()/, '初一'); }
  function gradeOf(klass) {
    var s = String(klass || '').trim();
    if (/^初一/.test(s)) return '初2029级'; // 兼容老格式「初一(18)班」「初一一十八班」
    var m = s.match(/^(花石|初|高)\d{4}级/);
    return m ? m[0] : '';
  }
  function makeKlass(grade, cNo, no) {
    var g = GRADES.indexOf(grade) >= 0 ? grade : DEFAULT_GRADE;
    return g + '(' + cNo + ')班 ' + no + '号';
  }

  function defaults() {
    return {
      version: 1,
      students: [],
      currentId: null,
      machineId: uid().slice(1, 6),
      pending: [],
      settings: {
        teacherPassword: meta.teacherPassword || 'c0f2e71f',
        siteTitle: meta.title,
        school: meta.school,
        showAnalysis: true,
        sequentialUnlock: false,
        showExpected: true,
        examShowFeedback: false
      }
    };
  }

  var data;
  try {
    data = JSON.parse(localStorage.getItem(KEY)) || defaults();
    var d = defaults();
    Object.keys(d.settings).forEach(function (k) {
      if (data.settings[k] === undefined) data.settings[k] = d.settings[k];
    });
    // 线上标题变化时同步一次，避免老浏览器 localStorage 里的旧标题一直覆盖新值；
    // 教师后续在「课程设置」里改的网站名称不会被反复覆盖
    if (data.settings.siteTitleVersion !== meta.title) {
      data.settings.siteTitle = meta.title;
      data.settings.siteTitleVersion = meta.title;
    }
    if (!Array.isArray(data.students)) data.students = [];
    if (!Array.isArray(data.pending)) data.pending = [];
    if (!data.machineId) { data.machineId = uid().slice(1, 6); }
    // 本地老格式升级为带年级的新文本；云端读取仍走 canonKlass 兼容旧键
    data.students.forEach(function (s) { s.klass = normalizeKlass(s.klass); });
    // 清除历史测试残留账号及其成绩
    data.students = data.students.filter(function (s) { return !isHiddenName(s.name); });
    dedupeStudents();
    save();
  } catch (e) { data = defaults(); }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); }
    catch (e) { console.warn('本地存储写入失败', e); }
  }

  function uid() {
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function findStudent(name, klass) {
    var n = String(name || '').trim(), k = canonKlass(String(klass || '').trim());
    return data.students.find(function (s) { return s.name === n && canonKlass(s.klass) === k; }) || null;
  }

  function zhNumber(s) {
    var d = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (s === '十') return 10;
    var p = s.split('十');
    if (p.length === 2) return (p[0] ? d[p[0]] : 1) * 10 + (p[1] ? d[p[1]] : 0);
    return d[s] === undefined ? null : d[s];
  }

  // 从班级文本中提取班号数字，兼容「初一(18)班30号」「初一十八班」「初一一班」
  function classNo(klass) {
    var s = String(klass || '').replace(/[（(]/g, '(').replace(/[)）]/g, ')');
    var m = s.match(/\((\d+)\)\s*班/) || s.match(/(\d+)\s*班/);
    if (m) return parseInt(m[1], 10);
    m = s.replace(/^初[一二三]/, '').match(/([零一二三四五六七八九十]+)\s*班/);
    return m ? zhNumber(m[1]) : null;
  }

  // 从班级文本中提取学号数字（「…12号」或结尾独立数字）；提取不到返回 null
  function noOf(klass) {
    var s = String(klass || '');
    var m = s.match(/(\d+)\s*号/) || s.match(/(\d+)\s*$/);
    return m ? parseInt(m[1], 10) : null;
  }

  function studentNo(s) { return s.no || noOf(s.klass); }

  // 成绩表只显示班级，不重复带学号
  function classLabel(klass) { return String(klass || '').replace(/\s*\d+\s*号\s*$/, '').trim(); }

  // 同一人的旧记录（班级格式不同、学号缺失）可能在多次同步中建成多行。
  // 按「姓名 + 班号 + 学号」合并；一边有学号时视为同一人，取每题最高分。
  function dedupeStudents() {
    var keep = [];
    data.students.forEach(function (s) {
      var cn = classNo(s.klass), no = studentNo(s), g = gradeOf(s.klass);
      var hit = keep.find(function (x) {
        if (x.name !== s.name || gradeOf(x.klass) !== g || classNo(x.klass) !== cn) return false;
        var xn = studentNo(x);
        return (xn == null || no == null || xn === no);
      });
      if (!hit) { keep.push(s); return; }
      // 优先保留有学号、班级格式更规范的记录
      var sGood = (no != null ? 2 : 0) + (/^\S+\(\d+\)班$/.test(classLabel(s.klass)) ? 1 : 0);
      var hNo = studentNo(hit);
      var hGood = (hNo != null ? 2 : 0) + (/^\S+\(\d+\)班$/.test(classLabel(hit.klass)) ? 1 : 0);
      var target = sGood > hGood ? s : hit, source = target === s ? hit : s;
      if (no != null && target.no == null) target.no = no;
      if (target.createdAt > source.createdAt) target.createdAt = source.createdAt;
      Object.keys(source.submissions || {}).forEach(function (pid) {
        var a = source.submissions[pid], b = target.submissions[pid];
        if (!b || (Number(a.bestScore || a.score || 0) > Number(b.bestScore || b.score || 0))) target.submissions[pid] = a;
        else {
          b.tries = Math.max(Number(b.tries) || 0, Number(a.tries) || 0);
          b.lastAt = Math.max(Number(b.lastAt) || 0, Number(a.lastAt) || 0);
        }
      });
      if (data.currentId === source.id) data.currentId = target.id;
    });
    if (keep.length !== data.students.length) data.students = keep;
  }

  function ensureStudent(name, klass, no) {
    var n = String(name || '').trim(), k = normalizeKlass(String(klass || '').trim());
    var cn = classNo(k), g = gradeOf(k);
    // 规范化匹配：姓名 + 年级 + 班号须一致（不同年级同名同班不会串成绩）
    var s = data.students.find(function (x) {
      return x.name === n && gradeOf(x.klass) === g && cn !== null && classNo(x.klass) === cn;
    }) || findStudent(n, k);
    if (!s) {
      s = { id: uid(), name: n, klass: k, createdAt: Date.now(), submissions: {} };
      data.students.push(s);
    }
    if (no !== undefined && no !== null && String(no) !== '') s.no = parseInt(no, 10);
    data.currentId = s.id;
    save();
    return s;
  }

  function current() {
    return data.students.find(function (s) { return s.id === data.currentId; }) || null;
  }

  function switchStudent(id) {
    if (data.students.some(function (s) { return s.id === id; })) { data.currentId = id; save(); }
    return current();
  }

  function submit(pid, result, extra) {
    var s = current();
    if (!s) return null;
    var old = s.submissions[pid] || { tries: 0, score: 0, status: '' };
    var rec = {
      status: result.status,
      score: result.score,
      maxScore: result.maxScore || (window.OJ_DATA.weeks.flatMap(function (w) { return w.problems; }).find(function (p) { return p.id === pid; }) || {}).points || 0,
      tries: (old.tries || 0) + 1,
      lastAt: Date.now(),
      lastCode: extra && extra.code || old.lastCode || '',
      lastAnswer: extra && extra.answer !== undefined ? extra.answer : (old.lastAnswer || ''),
      details: result.details || null
    };
    // 取历史最高分，重做错题不会掉分
    rec.bestScore = Math.max(old.bestScore || old.score || 0, rec.score);
    rec.bestStatus = old.bestStatus === 'AC' ? 'AC' : (rec.status === 'AC' ? 'AC' : (old.bestStatus || rec.status));
    s.submissions[pid] = rec;
    save();
    return rec;
  }

  function progress(student) {
    var weeks = window.OJ_DATA.weeks;
    var all = weeks.flatMap(function (w) { return w.problems; });
    var sub = student ? student.submissions : {};
    var solved = 0, score = 0, tried = 0;
    all.forEach(function (p) {
      var r = sub[p.id];
      if (r) {
        tried++;
        score += r.bestScore || r.score || 0;
        if ((r.bestScore || r.score || 0) >= p.points) solved++;
      }
    });
    var byWeek = weeks.map(function (w) {
      var ps = w.problems, ws = 0, wmax = 0, wdone = 0;
      var bscore = 0, bmax = 0, bdone = 0, btotal = 0;
      var adone = 0, atotal = 0;
      ps.forEach(function (p) {
        wmax += p.points;
        var r = sub[p.id];
        var sc = r ? (r.bestScore || r.score || 0) : 0;
        ws += sc;
        if (sc >= p.points) wdone++;
        if (!p.adv) {
          btotal++; bmax += p.points; bscore += sc;
          if (sc >= p.points) bdone++;
        } else {
          atotal++;
          if (sc >= p.points) adone++;
        }
      });
      return { week: w.id, title: w.title, exam: !!w.exam, score: ws, max: wmax, done: wdone, total: ps.length,
        basicScore: bscore, basicMax: bmax, basicDone: bdone, basicTotal: btotal,
        advDone: adone, advTotal: atotal };
    });
    // 完成度：某周基础任务全部完成记 1 分，某周进阶任务全部完成记 2 分（仅用于排序，不显示）
    var completion = 0;
    byWeek.forEach(function (w) {
      if (w.basicTotal > 0 && w.basicDone === w.basicTotal) completion += 1;
      if (w.advTotal > 0 && w.advDone === w.advTotal) completion += 2;
    });
    return {
      solved: solved, tried: tried, score: score, completion: completion,
      max: meta.totalPoints || all.reduce(function (a, p) { return a + p.points; }, 0),
      total: all.length, byWeek: byWeek
    };
  }

  function leaderboard() {
    return data.students.filter(function (s) { return !isHiddenName(s.name); }).map(function (s) {
      var p = progress(s);
      return {
        id: s.id, name: s.name, klass: s.klass, no: studentNo(s),
        solved: p.solved, score: p.score, completion: p.completion, max: p.max,
        grade: gradeOf(s.klass), cn: classNo(s.klass),
        rate: p.tried ? Math.round(p.solved / p.tried * 100) : 0,
        lastAt: Math.max.apply(null, [0].concat(Object.keys(s.submissions).map(function (k) { return s.submissions[k].lastAt || 0; })))
      };
    }).sort(function (a, b) { return b.completion - a.completion || b.solved - a.solved || a.name.localeCompare(b.name, 'zh'); });
  }

  /* CSV 工具 */
  function csvCell(v) {
    var s = String(v == null ? '' : v).replace(/"/g, '""');
    return /[",\n\r]/.test(s) ? '"' + s + '"' : s;
  }
  function csvParse(text) {
    var rows = [], row = [], cur = '', quoted = false;
    text = String(text).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
        else cur += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
  }

  function exportSummaryCSV() {
    var head = ['姓名', '年级', '班级', '通过题数', '总题数', '得分', '满分', '正确率', '最近提交'];
    var lines = [head.map(csvCell).join(',')];
    leaderboard().forEach(function (r) {
      lines.push([r.name, r.grade, r.klass, r.solved, meta.totalProblems, r.score, r.max, r.rate + '%',
        r.lastAt ? new Date(r.lastAt).toLocaleString('zh-CN') : ''].map(csvCell).join(','));
    });
    return lines.join('\n');
  }

  function exportDetailCSV() {
    var head = ['姓名', '年级', '班级', '题目ID', '状态', '最高分', '满分', '尝试次数', '提交时间'];
    var lines = [head.map(csvCell).join(',')];
    data.students.forEach(function (s) {
      Object.keys(s.submissions).forEach(function (pid) {
        var r = s.submissions[pid];
        lines.push([s.name, gradeOf(s.klass), s.klass, pid, r.bestStatus || r.status, r.bestScore || r.score, r.maxScore, r.tries,
          r.lastAt ? new Date(r.lastAt).toLocaleString('zh-CN') : ''].map(csvCell).join(','));
      });
    });
    return lines.join('\n');
  }

  function importDetailCSV(text) {
    var rows = csvParse(text);
    if (rows.length < 2) return { added: 0, updated: 0, error: '文件为空或格式不对' };
    var head = rows[0].map(function (x) { return String(x).trim(); });
    var ix = function (n) { return head.indexOf(n); };
    if (ix('姓名') < 0 || ix('题目ID') < 0 || ix('最高分') < 0) return { added: 0, updated: 0, error: '表头不匹配，请使用「导出明细 CSV」的格式' };
    var added = 0, updated = 0;
    rows.slice(1).forEach(function (r) {
      var name = String(r[ix('姓名')] || '').trim(), klass = String(r[ix('班级')] || '').trim();
      var pid = String(r[ix('题目ID')] || '').trim();
      var score = Number(r[ix('最高分')] || 0), maxScore = Number(r[ix('满分')] || 0);
      var parsed = Date.parse(String(r[ix('提交时间')] || ''));
      var stamp = isNaN(parsed) ? Date.now() : parsed;
      var tries = Number(r[ix('尝试次数')] || 1);
      if (!name || !pid) return;
      // 规范化匹配：姓名 + 年级 + 班号相同（兼容新旧班级写法），退化为原文匹配
      var cn = classNo(klass), g = gradeOf(klass);
      var s = data.students.find(function (x) {
        return x.name === name && gradeOf(x.klass) === g && cn !== null && classNo(x.klass) === cn;
      }) || findStudent(name, klass);
      if (!s) { s = { id: uid(), name: name, klass: normalizeKlass(klass), createdAt: Date.now(), submissions: {} }; data.students.push(s); added++; }
      var old = s.submissions[pid];
      if (!old) { s.submissions[pid] = { status: String(r[ix('状态')] || 'AC'), score: score, bestScore: score, bestStatus: score >= maxScore ? 'AC' : String(r[ix('状态')] || 'WA'), maxScore: maxScore, tries: tries, lastAt: stamp }; updated++; }
      else {
        old.tries = Math.max(old.tries || 0, tries);
        old.lastAt = Math.max(old.lastAt || 0, stamp);
        if (score > (old.bestScore || old.score || 0)) { old.bestScore = score; old.score = score; old.bestStatus = score >= maxScore ? 'AC' : old.bestStatus; updated++; }
      }
    });
    if (!data.currentId && data.students.length) data.currentId = data.students[0].id;
    save();
    return { added: added, updated: updated, error: '' };
  }

  /* 待上报队列：断网时先存本机，联网后自动补传 */
  function queuePush(rec) {
    var copy = Object.assign({}, rec);
    copy._id = 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    data.pending.push(copy);
    if (data.pending.length > 400) data.pending.splice(0, data.pending.length - 400);
    save();
    return copy._id;
  }
  function pending() { return data.pending; }
  function dropPending(ids) {
    if (!ids || !ids.length) return;
    var set = {}; ids.forEach(function (i) { set[i] = 1; });
    data.pending = data.pending.filter(function (r) { return !set[r._id]; });
    save();
  }

  /* 把云端流水合并进本机：同一学生同一题只保留最高分 */
  function mergeCloudRows(rows) {
    var best = {}, added = 0, updated = 0;
    // 只接纳题库内 pid，忽略探针/脏数据（如误写入的 __probe__ 记录），避免生成幽灵学生
    var validPid = {};
    (window.OJ_DATA.weeks || []).forEach(function (w) {
      (w.problems || []).forEach(function (p) { validPid[p.id] = 1; });
    });
    (rows || []).forEach(function (r) {
      if (!validPid[String(r.pid)]) return;
      var k = String(r.student_key) + '||' + String(r.pid);
      var sc = Number(r.score) || 0;
      if (!best[k] || sc > Number(best[k].score || 0)) best[k] = r;
    });
    Object.keys(best).forEach(function (k) {
      var r = best[k], sc = Number(r.score) || 0, mx = Number(r.max_score) || 0;
      var at = Date.parse(r.submitted_at); if (isNaN(at)) at = Date.now();
      var name = String(r.name || '').trim(), klass = String(r.klass || '').trim();
      if (!name || !r.pid || isHiddenName(name)) return;
      var s = findStudent(name, klass);
      if (!s) {
        // 宽松匹配：姓名 + 年级 + 班号 + 学号（兼容清洗前自由格式，同时隔离跨年级同名同班）
        var cn = classNo(klass), nok = noOf(klass), g = gradeOf(klass);
        s = data.students.find(function (x) {
          var xn = studentNo(x);
          return x.name === name && gradeOf(x.klass) === g && cn !== null && classNo(x.klass) === cn &&
            (xn == null || nok == null || xn === nok);
        }) || null;
        if (s) s.klass = normalizeKlass(klass); // 顺带把旧记录升级为规范格式
      }
      if (!s) { s = { id: uid(), name: name, klass: normalizeKlass(klass), createdAt: Date.now(), submissions: {} }; data.students.push(s); added++; }
      var old = s.submissions[r.pid];
      if (!old) {
        s.submissions[r.pid] = {
          status: String(r.status || 'AC'), score: sc, bestScore: sc,
          bestStatus: sc >= mx ? 'AC' : String(r.status || 'WA'),
          maxScore: mx, tries: Number(r.tries) || 1, lastAt: at
        };
        updated++;
      } else if (sc > (old.bestScore || old.score || 0)) {
        old.score = sc; old.bestScore = sc;
        old.bestStatus = sc >= mx ? 'AC' : old.bestStatus;
        if (mx) old.maxScore = mx;
        old.lastAt = Math.max(old.lastAt || 0, at);
        old.tries = Math.max(old.tries || 0, Number(r.tries) || 1);
        updated++;
      }
    });
    dedupeStudents();
    save();
    return { added: added, updated: updated };
  }

  function resetAll() { data = defaults(); save(); }

  // 只清本机学生与提交，保留教师设置；随后从云端重建成绩
  function resetStudents() {
    data.students = [];
    data.pending = [];
    data.currentId = null;
    save();
  }

  window.OJStore = {
    get data() { return data; },
    get settings() { return data.settings; },
    get machineId() { return data.machineId; },
    save: save, current: current, ensureStudent: ensureStudent, switchStudent: switchStudent, classNo: classNo, classLabel: classLabel,
    visibleStudents: function () { return data.students.filter(function (s) { return !isHiddenName(s.name); }); },
    grades: GRADES, defaultGrade: DEFAULT_GRADE, isOpenGrade: isOpenGrade, gradeOf: gradeOf, makeKlass: makeKlass, canonKlass: canonKlass,
    submit: submit, progress: progress, leaderboard: leaderboard,
    exportSummaryCSV: exportSummaryCSV, exportDetailCSV: exportDetailCSV,
    importDetailCSV: importDetailCSV, resetAll: resetAll, resetStudents: resetStudents, csvParse: csvParse,
    queuePush: queuePush, pending: pending, dropPending: dropPending,
    mergeCloudRows: mergeCloudRows
  };
})();
