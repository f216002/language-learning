/* 語言學習 — 🎧 聽力練習（Podcast 原聲同步字幕，2027/01/01 新增）
   資料與音檔放 Firebase Storage 的 langlearn-listening/（須登入讀取、僅管理員寫入，
   規則同 songs/、v4-bank/）。本檔只負責前端：集數清單 → 逐句同步字幕播放。
   難句標記與播放進度存 Firestore langlearn/{uid}/listening/{episodeId}（本人空間）。 */
(function () {
  'use strict';

  var INDEX_PATH = 'langlearn-listening/index.json';
  var loaded = false, loading = false;
  var episodes = [], ep = null, S = [];
  var cur = 0, mode = 'full', loop = false, pauseAtEnd = false,
      autoScroll = true, starOnly = false, revealed = -1;
  var stars = new Set(), saveTimer = null;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(t) {
    t = Math.max(0, t || 0);
    return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  }
  function audio() { return $('llListenAudio'); }

  function themeHi(s) {
    var out = esc(s);
    (ep.themeHi || []).forEach(function (w) {
      out = out.split(esc(w)).join('<span class="ls-theme">' + esc(w) + '</span>');
    });
    return out;
  }
  function themeRoman(s) {
    var out = esc(s);
    (ep.themeRoman || []).forEach(function (w) {
      out = out.replace(new RegExp('(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'),
        '<span class="ls-theme">$1</span>');
    });
    return out;
  }

  /* ---------- Storage 讀取（登入身份） ---------- */
  async function fetchStorageJson(path) {
    var url = await window.firebase.storage().ref(path).getDownloadURL();
    var resp = await fetch(url);
    if (!resp.ok) throw new Error('下載失敗 ' + resp.status);
    return resp.json();
  }

  async function loadIndex() {
    if (loaded || loading) return;
    loading = true;
    var box = $('lsEpisodeList');
    box.innerHTML = '<p class="muted">載入聽力集數中…</p>';
    try {
      var data = await fetchStorageJson(INDEX_PATH);
      episodes = data.episodes || [];
      loaded = true;
      renderEpisodeList();
    } catch (err) {
      console.error('listening index load failed', err);
      box.innerHTML = '<p class="muted">聽力集數載入失敗，請確認已登入後重新整理。' +
        '<br><span class="en-sub">' + esc(err && err.message || err) + '</span></p>';
      loaded = false;
    } finally { loading = false; }
  }

  function renderEpisodeList() {
    var box = $('lsEpisodeList');
    if (!episodes.length) { box.innerHTML = '<p class="muted">目前還沒有聽力集數。</p>'; return; }
    box.innerHTML = episodes.map(function (e, i) {
      return '<button type="button" class="ls-episode" data-ep="' + i + '">' +
        '<span class="ls-ep-title">🎧 ' + esc(e.title) + '</span>' +
        '<span class="ls-ep-sub">' + esc(e.subtitle || '') + '</span>' +
        '<span class="ls-ep-meta">' + esc(e.langName || '') + '・' + fmt(e.duration) +
        '・' + e.sentenceCount + ' 句・原聲同步字幕</span></button>';
    }).join('');
    box.querySelectorAll('[data-ep]').forEach(function (btn) {
      btn.addEventListener('click', function () { openEpisode(episodes[+btn.dataset.ep]); });
    });
  }

  /* ---------- 個人進度（難句＋上次位置） ---------- */
  function progressRef() {
    var u = window.LL_AUTH && window.LL_AUTH.user;
    if (!u || !ep) return null;
    return window.firebase.firestore()
      .collection('langlearn').doc(u.uid).collection('listening').doc(ep.id);
  }
  async function loadProgress() {
    stars = new Set();
    var resumeAt = 0;
    try {
      var ref = progressRef();
      if (ref) {
        var snap = await ref.get();
        if (snap.exists) {
          var d = snap.data();
          if (Array.isArray(d.stars)) stars = new Set(d.stars);
          if (typeof d.lastPos === 'number') resumeAt = d.lastPos;
        }
      }
    } catch (err) { console.warn('listening progress load failed', err); }
    return resumeAt;
  }
  function saveProgress() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async function () {
      try {
        var ref = progressRef();
        if (!ref) return;
        await ref.set({
          stars: Array.from(stars),
          lastPos: audio() ? audio().currentTime : 0,
          updatedAt: window.firebase.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      } catch (err) { console.warn('listening progress save failed', err); }
    }, 800);
  }

  /* ---------- 開啟一集 ---------- */
  async function openEpisode(e) {
    ep = e;
    $('lsListCard').hidden = true;
    $('lsPlayerCard').hidden = false;
    $('lsTitle').textContent = '🎧 ' + e.title;
    $('lsSubtitle').textContent = e.subtitle || '';
    $('lsTTot').textContent = fmt(e.duration);
    $('lsTCur').textContent = '0:00';
    $('lsList').innerHTML = '<p class="muted">載入字幕中…</p>';
    try {
      var results = await Promise.all([
        fetchStorageJson(e.dataPath),
        window.firebase.storage().ref(e.audioPath).getDownloadURL()
      ]);
      S = results[0].sentences || [];
      var resumeAt = await loadProgress();
      buildList();
      var a = audio();
      a.src = results[1];
      a.playbackRate = 1;
      cur = 0; revealed = -1; starOnly = false;
      $('lsStarFilterBtn').classList.remove('on');
      // Always start from the beginning; offer resume as an explicit button
      // (2027/01/01 Cheng: auto-resume surprised him after a test session).
      var rb = $('lsResumeBtn');
      if (resumeAt > 5 && resumeAt < e.duration - 10) {
        rb.textContent = '⏩ 繼續上次 ' + fmt(resumeAt);
        rb.hidden = false;
        rb.onclick = function () {
          a.currentTime = resumeAt;
          cur = idxAt(resumeAt);
          rb.hidden = true;
          render();
          a.play();
        };
      } else {
        rb.hidden = true;
        rb.onclick = null;
      }
      render();
    } catch (err) {
      console.error('episode load failed', err);
      $('lsList').innerHTML = '<p class="muted">這一集載入失敗，請重新整理再試。' +
        '<br><span class="en-sub">' + esc(err && err.message || err) + '</span></p>';
    }
  }

  function buildList() {
    var html = '', lastSec = '';
    S.forEach(function (s, i) {
      if (s.section !== lastSec) {
        lastSec = s.section;
        html += '<h3 class="ls-sec">' + esc(s.section) + '</h3>';
      }
      html += '<div class="ls-sent" id="lsSent' + i + '" data-i="' + i + '">' +
        '<div class="ls-time">' + fmt(s.start) + '</div>' +
        '<div class="ls-body"><div class="ls-hi">' + themeHi(s.hi) + '</div>' +
        '<div class="ls-roman">' + themeRoman(s.roman) + '</div>' +
        '<div class="ls-zh">' + esc(s.zh) + '</div></div>' +
        '<div class="ls-cardbtns">' +
        '<button type="button" class="ls-repeat" data-repeat="' + i +
        '" title="重複播放這一句">🔁</button>' +
        '<button type="button" class="ls-star' + (stars.has(i) ? ' on' : '') +
        '" data-star="' + i + '" title="標記難句">' + (stars.has(i) ? '★' : '☆') +
        '</button></div></div>';
    });
    $('lsList').innerHTML = html;
    $('lsList').querySelectorAll('.ls-sent').forEach(function (el) {
      el.addEventListener('click', function (ev) {
        if (ev.target.dataset && (ev.target.dataset.star !== undefined ||
            ev.target.dataset.repeat !== undefined)) return;
        seekTo(+el.dataset.i, true);
      });
    });
    $('lsList').querySelectorAll('[data-star]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var i = +btn.dataset.star;
        if (stars.has(i)) stars.delete(i); else stars.add(i);
        btn.classList.toggle('on', stars.has(i));
        btn.textContent = stars.has(i) ? '★' : '☆';
        saveProgress();
        applyStarFilter();
      });
    });
    $('lsList').querySelectorAll('[data-repeat]').forEach(function (btn) {
      btn.addEventListener('click', function () { toggleRepeat(+btn.dataset.repeat); });
    });
    applyStarFilter();
  }

  // 2027/01/01 Cheng: repeat button on main card + every sentence card.
  // Click = loop that sentence; click again = stop looping, play on.
  function syncLoopUI() {
    $('lsLoopBtn').classList.toggle('on', loop);
    $('lsRepeatBtn').classList.toggle('on', loop);
  }
  function toggleRepeat(i) {
    if (loop && cur === i) { loop = false; syncLoopUI(); render(); return; }
    loop = true; syncLoopUI();
    seekTo(i, true, true);
  }

  function applyStarFilter() {
    S.forEach(function (s, i) {
      var el = $('lsSent' + i);
      if (el) el.style.display = (!starOnly || stars.has(i)) ? '' : 'none';
    });
    document.querySelectorAll('#lsList .ls-sec').forEach(function (h) {
      h.style.display = starOnly ? 'none' : '';
    });
  }

  function idxAt(t) {
    for (var i = 0; i < S.length; i++) if (t >= S[i].start && t < S[i].end) return i;
    return t < (S[0] ? S[0].start : 0) ? 0 : S.length - 1;
  }

  function render() {
    if (!S.length) return;
    var s = S[cur];
    $('lsCurSec').textContent = s.section;
    $('lsCurIdx').textContent = '第 ' + (cur + 1) + ' / ' + S.length + ' 句';
    var blind = mode === 'blind' && revealed !== cur;
    $('lsCurHi').innerHTML = themeHi(s.hi);
    $('lsCurRoman').innerHTML = themeRoman(s.roman);
    $('lsCurZh').textContent = s.zh;
    $('lsCurHi').classList.toggle('ls-blurred', blind);
    $('lsCurRoman').classList.toggle('ls-blurred', blind);
    $('lsCurZh').classList.toggle('ls-blurred', blind || mode === 'nozh');
    $('lsRevealHint').style.display = blind ? 'block' : 'none';
    S.forEach(function (_, i) {
      var el = $('lsSent' + i);
      if (!el) return;
      el.classList.toggle('active', i === cur);
      var b = mode === 'blind' && revealed !== i;
      el.querySelector('.ls-hi').classList.toggle('ls-blurred', b);
      el.querySelector('.ls-roman').classList.toggle('ls-blurred', b);
      el.querySelector('.ls-zh').classList.toggle('ls-blurred', b || mode === 'nozh');
      var rb = el.querySelector('.ls-repeat');
      if (rb) rb.classList.toggle('on', loop && i === cur);
    });
    if (autoScroll && audio() && !audio().paused) {
      var el = $('lsSent' + cur);
      if (el) {
        // Keep the active sentence below the sticky bars. On phones the
        // current-sentence card is not sticky (2027/01/02), so only the
        // topbar+tabs offset applies and scrolling is not pulled back up.
        var sticky = document.querySelector('.ls-sticky');
        var isSticky = sticky && getComputedStyle(sticky).position === 'sticky';
        var off = (isSticky ? sticky.offsetHeight : 0) + 124;
        window.scrollTo({
          top: el.getBoundingClientRect().top + window.scrollY - off,
          behavior: 'smooth'
        });
      }
    }
  }

  function seekTo(i, play, keepLoop) {
    if (!S.length) return;
    if (!keepLoop && loop) { loop = false; syncLoopUI(); }
    cur = Math.max(0, Math.min(S.length - 1, i));
    audio().currentTime = S[cur].start + 0.01;
    render();
    if (play) audio().play();
  }

  /* ---------- 事件綁定 ---------- */
  function bind() {
    var a = audio();
    if (!a) return;
    $('lsBackBtn').addEventListener('click', function () {
      a.pause(); saveProgress();
      $('lsPlayerCard').hidden = true;
      $('lsListCard').hidden = false;
    });
    $('lsCurBox').addEventListener('click', function () {
      if (mode === 'blind') { revealed = cur; render(); }
    });
    $('lsPlayBtn').addEventListener('click', function () {
      if (a.paused) { $('lsResumeBtn').hidden = true; a.play(); }
      else { a.pause(); saveProgress(); }
    });
    $('lsPrevBtn').addEventListener('click', function () {
      seekTo(a.currentTime - S[cur].start > 1.2 ? cur : cur - 1, true);
    });
    $('lsNextBtn').addEventListener('click', function () { seekTo(cur + 1, true); });
    $('lsSeek').addEventListener('input', function (e) {
      if (ep) a.currentTime = e.target.value / 1000 * ep.duration;
    });
    $('lsModeRow').addEventListener('click', function (e) {
      if (!e.target.dataset.mode) return;
      mode = e.target.dataset.mode; revealed = -1;
      $('lsModeRow').querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('on', b === e.target);
      });
      render();
    });
    $('lsSpeedRow').addEventListener('click', function (e) {
      if (!e.target.dataset.speed) return;
      a.playbackRate = +e.target.dataset.speed;
      $('lsSpeedRow').querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('on', b === e.target);
      });
    });
    $('lsLoopBtn').addEventListener('click', function () {
      loop = !loop; syncLoopUI(); render();
    });
    $('lsRepeatBtn').addEventListener('click', function () { toggleRepeat(cur); });
    $('lsPauseBtn').addEventListener('click', function (e) {
      pauseAtEnd = !pauseAtEnd; e.currentTarget.classList.toggle('on', pauseAtEnd);
    });
    $('lsScrollBtn').addEventListener('click', function (e) {
      autoScroll = !autoScroll; e.currentTarget.classList.toggle('on', autoScroll);
    });
    $('lsStarFilterBtn').addEventListener('click', function (e) {
      starOnly = !starOnly; e.currentTarget.classList.toggle('on', starOnly);
      applyStarFilter();
    });
    a.addEventListener('play', function () { $('lsPlayBtn').textContent = '⏸'; });
    a.addEventListener('pause', function () { $('lsPlayBtn').textContent = '▶'; });
    a.addEventListener('ended', saveProgress);
    a.addEventListener('timeupdate', function () {
      if (!S.length || !ep) return;
      var t = a.currentTime;
      $('lsTCur').textContent = fmt(t);
      if (document.activeElement !== $('lsSeek')) {
        $('lsSeek').value = t / ep.duration * 1000;
      }
      if ((loop || pauseAtEnd) && t >= S[cur].speech_end + 0.15 && t < S[cur].end) {
        if (loop) { a.currentTime = S[cur].start + 0.01; return; }
        a.pause(); a.currentTime = S[cur].end - 0.05; saveProgress(); return;
      }
      var idx = idxAt(t);
      if (idx !== cur) { cur = idx; render(); }
    });
    /* 第一次切到聽力分頁才載入集數清單（省流量） */
    var nav = $('nav-listening');
    if (nav) nav.addEventListener('click', loadIndex);
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.setActionHandler('previoustrack', function () { seekTo(cur - 1, true); });
        navigator.mediaSession.setActionHandler('nexttrack', function () { seekTo(cur + 1, true); });
      } catch (e) { /* 不支援就略過 */ }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else bind();
})();
