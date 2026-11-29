// The landing page's two moving parts: the hero, where a prompt is typed and the office video answers it, and the
// feature clips, which play only while they are on screen so a phone doesn't decode six videos at once.
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const body = document.getElementById('term-body'), title = document.getElementById('term-title'), video = document.getElementById('hero-video');
  const TOOLS = ['Claude Code', 'Codex', 'Cursor', 'Antigravity', 'T3 Code'];
  const PROMPT = 'Review the login changes before I merge';
  // What the terminal prints, timed to the clip (seconds into intern.mp4), so the two tell one story side by side.
  const LINES = [
    [0.4, '<span class="tool">●</span> Calls a subagent to review src/auth'],
    [3.2, '  <span class="dim">⎿</span> Reading src/auth/session.ts'],
    [6.0, '  <span class="dim">⎿</span> Running npm test'],
    [9.0, '  <span class="dim">⎿</span> <span class="ok">Done</span> · 2 notes, nothing blocking'],
    [11.5, '<span class="tool">●</span> Looks good to merge. Two small notes:'],
    [12.4, '  <span class="dim">1.</span> session.ts: expire the cookie on logout'],
    [13.2, '  <span class="dim">2.</span> add a test for the wrong-password path'],
  ];
  const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const head = `<span class="dim">~/listly</span>\n<span class="dim">›</span> `;
  let tool = 0, shown = 0, typing = null;

  const render = (typed, caret) => {
    body.innerHTML = head + `<span class="you">${esc(typed)}</span>` + (caret ? '<span class="caret"></span>' : '')
      + (shown ? '\n\n' + LINES.slice(0, shown).map(l => l[1]).join('\n') : '');
  };

  // No motion: the whole exchange at once, and the video waits for the visitor to press play.
  if (reduced) {
    shown = LINES.length; render(PROMPT, false);
    video.controls = true;
  } else {
    // Autoplay blocked, or no way to play the video: show the whole exchange and let them press play.
    const play = () => video.play().catch(() => { video.controls = true; shown = LINES.length; render(PROMPT, false); });
    const start = () => {
      title.textContent = `~/listly · ${TOOLS[tool]}`;
      shown = 0; video.pause(); video.currentTime = 0;
      let i = 0; render('', true);
      clearInterval(typing);
      typing = setInterval(() => {
        i++; render(PROMPT.slice(0, i), true);
        if (i >= PROMPT.length) { clearInterval(typing); setTimeout(() => { render(PROMPT, false); play(); }, 450); }
      }, 42);
    };
    video.addEventListener('timeupdate', () => {
      let n = 0; while (n < LINES.length && video.currentTime >= LINES[n][0]) n++;
      if (n !== shown) { shown = n; render(PROMPT, false); }
    });
    // Each round names the next tool, so the hero says "any of these" without a word.
    video.addEventListener('ended', () => setTimeout(() => { tool = (tool + 1) % TOOLS.length; start(); }, 1800));
    // Start when the hero is on screen, and hold the clip while it is scrolled away.
    let started = false;
    new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !started) { started = true; start(); }
      else if (!e.isIntersecting && !video.paused) video.pause();
      else if (e.isIntersecting && video.paused && shown && !video.ended) play();
    }, { threshold: .35 }).observe(document.getElementById('stage'));
  }

  const clips = document.querySelectorAll('video[data-clip]');
  if (reduced) clips.forEach(v => { v.controls = true; v.preload = 'metadata'; });
  else {
    const io = new IntersectionObserver(entries => entries.forEach(e => {
      if (e.isIntersecting) e.target.play().catch(() => { e.target.controls = true; });
      else e.target.pause();
    }), { threshold: .5 });
    clips.forEach(v => io.observe(v));
  }
})();
