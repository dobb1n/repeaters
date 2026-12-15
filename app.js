(() => {
  'use strict';

  const STORAGE_KEY = 'repeaters_timer_settings_v1';
  const SOUND_KEY = 'repeaters_timer_sound_v1';

  const DEFAULT_SETTINGS = {
    getReady: 10,
    hang: 7,
    rest: 3,
    rounds: 6,
    breakTime: 180,
  };

  // DOM Elements
  const appEl = document.getElementById('app');
  const themeColorMeta = document.getElementById('theme-color-meta');

  // Setup view elements
  const setupView = document.getElementById('setup-view');
  const timerForm = document.getElementById('timer-form');
  const formError = document.getElementById('form-error');
  const sessionSummary = document.getElementById('session-summary');

  const inputs = {
    getReady: document.getElementById('input-get-ready'),
    hang: document.getElementById('input-hang'),
    rest: document.getElementById('input-rest'),
    rounds: document.getElementById('input-rounds'),
    breakTime: document.getElementById('input-break'),
  };

  // Active timer view elements
  const timerView = document.getElementById('timer-view');
  const roundBadge = document.getElementById('round-badge');
  const currentPhaseLabel = document.getElementById('current-phase-label');
  const currentCountdown = document.getElementById('current-countdown');
  const currentSubtext = document.getElementById('current-subtext');
  const phaseProgressBar = document.getElementById('phase-progress-bar');

  const panelNext = document.getElementById('panel-next');
  const nextPhaseLabel = document.getElementById('next-phase-label');
  const nextPhaseDetail = document.getElementById('next-phase-detail');

  const btnPause = document.getElementById('btn-pause');
  const btnStop = document.getElementById('btn-stop');

  // Break view elements
  const breakView = document.getElementById('break-view');
  const breakBadge = document.getElementById('break-badge');
  const breakPhaseLabel = document.getElementById('break-phase-label');
  const breakCountdown = document.getElementById('break-countdown');
  const breakSubtext = document.getElementById('break-subtext');
  const breakProgressBar = document.getElementById('break-progress-bar');
  const btnBreakPause = document.getElementById('btn-break-pause');
  const btnBreakStop = document.getElementById('btn-break-stop');
  const btnGoAgain = document.getElementById('btn-go-again');
  const btnEdit = document.getElementById('btn-edit');

  const soundButtons = [
    document.getElementById('setup-sound-toggle'),
    document.getElementById('timer-sound-toggle'),
    document.getElementById('break-sound-toggle'),
  ];

  // Theme colors for mobile browser chrome
  const THEME_COLORS = {
    setup: '#f5f5f0',
    get_ready: '#facc15',
    hang: '#dc2626',
    rest: '#16a34a',
    break: '#cde7f4',
  };

  // Application state
  let soundEnabled = loadSoundPreference();
  let audioCtx = null;
  let wakeLock = null;

  let config = loadSettings();
  let phases = [];
  let currentPhaseIndex = 0;
  let phaseEndTime = 0;
  let remainingMs = 0;
  let isRunning = false;
  let isPaused = false;
  let rafId = null;
  let fallbackIntervalId = null;
  let lastCountdownCue = null;

  // =========================================================================
  // Persistence & Formatting Helpers
  // =========================================================================

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return {
        getReady: isFiniteNumber(parsed.getReady) && parsed.getReady >= 0 ? parsed.getReady : DEFAULT_SETTINGS.getReady,
        hang: isFiniteNumber(parsed.hang) && parsed.hang > 0 ? parsed.hang : DEFAULT_SETTINGS.hang,
        rest: isFiniteNumber(parsed.rest) && parsed.rest >= 0 ? parsed.rest : DEFAULT_SETTINGS.rest,
        rounds: Number.isInteger(parsed.rounds) && parsed.rounds >= 1 ? parsed.rounds : DEFAULT_SETTINGS.rounds,
        breakTime: isFiniteNumber(parsed.breakTime) && parsed.breakTime >= 0 ? parsed.breakTime : DEFAULT_SETTINGS.breakTime,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // Ignore storage quota or private mode failures
    }
  }

  function loadSoundPreference() {
    try {
      const raw = localStorage.getItem(SOUND_KEY);
      return raw === null ? true : raw === 'true';
    } catch {
      return true;
    }
  }

  function saveSoundPreference(enabled) {
    try {
      localStorage.setItem(SOUND_KEY, String(enabled));
    } catch {
      // Ignore
    }
  }

  function isFiniteNumber(val) {
    return typeof val === 'number' && Number.isFinite(val);
  }

  function formatDurationCompact(seconds) {
    if (seconds < 60) {
      return `${formatNumberClean(seconds)}s`;
    }
    const totalRounded = Math.round(seconds);
    const hrs = Math.floor(totalRounded / 3600);
    const mins = Math.floor((totalRounded % 3600) / 60);
    const secs = totalRounded % 60;
    if (hrs > 0) {
      return `${hrs}h ${mins}m ${secs}s`;
    }
    return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
  }

  function formatClock(seconds) {
    const total = Math.max(0, Math.ceil(seconds));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hrs > 0) {
      return `${hrs}:${pad(mins)}:${pad(secs)}`;
    }
    return `${mins}:${pad(secs)}`;
  }

  function formatNumberClean(n) {
    return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
  }

  function formatCountdownSeconds(ms, totalDurationSec) {
    const hasFraction = !Number.isInteger(totalDurationSec);
    if (hasFraction) {
      return Math.max(0, ms / 1000).toFixed(1);
    }
    return String(Math.max(0, Math.ceil(ms / 1000)));
  }

  // =========================================================================
  // Audio Cues (Web Audio API)
  // =========================================================================

  function ensureAudioContext() {
    if (!soundEnabled) return null;
    try {
      if (!audioCtx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        audioCtx = new AudioContextClass();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playTone(freq, durationSec, type = 'sine', gainPeak = 0.18, startOffset = 0) {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  function playCue(kind) {
    if (!soundEnabled) return;
    switch (kind) {
      case 'tick':
        playTone(587.33, 0.09, 'triangle', 0.14); // D5
        break;
      case 'hang':
        playTone(880, 0.22, 'sine', 0.22); // A5
        break;
      case 'rest':
        playTone(523.25, 0.2, 'sine', 0.18); // C5
        break;
      case 'break':
        // Warm major triad arpeggio for arriving at the island
        playTone(523.25, 0.28, 'sine', 0.16, 0);
        playTone(659.25, 0.28, 'sine', 0.16, 0.11);
        playTone(783.99, 0.45, 'sine', 0.18, 0.22);
        break;
      case 'complete':
        playTone(659.25, 0.2, 'sine', 0.16, 0);
        playTone(783.99, 0.2, 'sine', 0.16, 0.12);
        playTone(1046.5, 0.42, 'sine', 0.18, 0.24);
        break;
      default:
        break;
    }
  }

  function syncSoundButtons() {
    soundButtons.forEach((btn) => {
      if (btn) {
        btn.setAttribute('aria-pressed', String(soundEnabled));
      }
    });
  }

  function toggleSound() {
    soundEnabled = !soundEnabled;
    saveSoundPreference(soundEnabled);
    syncSoundButtons();
    if (soundEnabled) {
      ensureAudioContext();
      playCue('tick');
    }
  }

  // =========================================================================
  // Screen Wake Lock (keeps mobile display awake during workout)
  // =========================================================================

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch {
      // Wake lock may be denied on low battery or unsupported contexts
    }
  }

  async function releaseWakeLock() {
    if (!wakeLock) return;
    try {
      await wakeLock.release();
    } catch {
      // Ignore
    } finally {
      wakeLock = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isRunning && !isPaused) {
      requestWakeLock();
    }
  });

  // =========================================================================
  // Input Validation & Summary
  // =========================================================================

  function populateInputs(settings) {
    inputs.getReady.value = settings.getReady;
    inputs.hang.value = settings.hang;
    inputs.rest.value = settings.rest;
    inputs.rounds.value = settings.rounds;
    inputs.breakTime.value = settings.breakTime;
    updateSummary();
  }

  function readAndValidateInputs() {
    clearErrors();

    const raw = {
      getReady: inputs.getReady.value.trim(),
      hang: inputs.hang.value.trim(),
      rest: inputs.rest.value.trim(),
      rounds: inputs.rounds.value.trim(),
      breakTime: inputs.breakTime.value.trim(),
    };

    const parsed = {
      getReady: raw.getReady === '' ? NaN : Number(raw.getReady),
      hang: raw.hang === '' ? NaN : Number(raw.hang),
      rest: raw.rest === '' ? NaN : Number(raw.rest),
      rounds: raw.rounds === '' ? NaN : Number(raw.rounds),
      breakTime: raw.breakTime === '' ? NaN : Number(raw.breakTime),
    };

    const checks = [
      {
        key: 'getReady',
        valid: isFiniteNumber(parsed.getReady) && parsed.getReady >= 0,
        message: 'Enter a valid number of seconds (0 or more) for Get Ready.',
      },
      {
        key: 'hang',
        valid: isFiniteNumber(parsed.hang) && parsed.hang > 0,
        message: 'Enter a Hang duration greater than 0 seconds.',
      },
      {
        key: 'rest',
        valid: isFiniteNumber(parsed.rest) && parsed.rest >= 0,
        message: 'Enter a valid number of seconds (0 or more) for Rest.',
      },
      {
        key: 'rounds',
        valid: Number.isInteger(parsed.rounds) && parsed.rounds >= 1,
        message: 'Enter a whole number of Rounds (at least 1).',
      },
      {
        key: 'breakTime',
        valid: isFiniteNumber(parsed.breakTime) && parsed.breakTime >= 0,
        message: 'Enter a valid number of seconds (0 or more) for Break.',
      },
    ];

    for (const check of checks) {
      if (!check.valid) {
        const card = inputs[check.key].closest('.field-card');
        if (card) card.classList.add('has-error');
        showError(check.message);
        inputs[check.key].focus();
        return null;
      }
    }

    return parsed;
  }

  function clearErrors() {
    formError.hidden = true;
    formError.textContent = '';
    Object.values(inputs).forEach((el) => {
      const card = el.closest('.field-card');
      if (card) card.classList.remove('has-error');
    });
  }

  function showError(message) {
    formError.textContent = message;
    formError.hidden = false;
  }

  function updateSummary() {
    const getReady = Number(inputs.getReady.value);
    const hang = Number(inputs.hang.value);
    const rest = Number(inputs.rest.value);
    const rounds = Number(inputs.rounds.value);
    const breakTime = Number(inputs.breakTime.value);

    if (
      !isFiniteNumber(getReady) || getReady < 0 ||
      !isFiniteNumber(hang) || hang <= 0 ||
      !isFiniteNumber(rest) || rest < 0 ||
      !Number.isInteger(rounds) || rounds < 1 ||
      !isFiniteNumber(breakTime) || breakTime < 0
    ) {
      sessionSummary.textContent = '';
      return;
    }

    const activeWorkSec = getReady + rounds * hang + Math.max(0, rounds - 1) * rest;
    const breakPart = breakTime > 0 ? ` · Break: ${formatDurationCompact(breakTime)}` : '';
    sessionSummary.textContent = `Set: ${formatDurationCompact(activeWorkSec)}${breakPart}`;
  }

  // =========================================================================
  // Phase Schedule Builder
  // =========================================================================

  function buildPhases(settings) {
    const list = [];

    if (settings.getReady > 0) {
      list.push({
        type: 'get_ready',
        label: 'GET READY',
        durationSec: settings.getReady,
        round: 0,
        totalRounds: settings.rounds,
      });
    }

    for (let r = 1; r <= settings.rounds; r += 1) {
      list.push({
        type: 'hang',
        label: 'HANG',
        durationSec: settings.hang,
        round: r,
        totalRounds: settings.rounds,
      });

      // Repeat hang and rest for the number of rounds; after the final hang,
      // proceed directly into the pale blue Break interval.
      if (r < settings.rounds && settings.rest > 0) {
        list.push({
          type: 'rest',
          label: 'REST',
          durationSec: settings.rest,
          round: r,
          totalRounds: settings.rounds,
        });
      }
    }

    list.push({
      type: 'break',
      label: 'TAKE A BREAK',
      durationSec: settings.breakTime,
      round: settings.rounds,
      totalRounds: settings.rounds,
    });

    return list;
  }

  // =========================================================================
  // Timer Execution & Rendering
  // =========================================================================

  function setThemeColor(key) {
    if (themeColorMeta && THEME_COLORS[key]) {
      themeColorMeta.setAttribute('content', THEME_COLORS[key]);
    }
  }

  function showView(viewName) {
    appEl.dataset.view = viewName;
    setupView.hidden = viewName !== 'setup';
    timerView.hidden = viewName !== 'timer';
    breakView.hidden = viewName !== 'break';
  }

  function setPausedState(paused) {
    isPaused = paused;
    timerView.classList.toggle('is-paused', paused);
    breakView.classList.toggle('is-paused', paused);
    btnPause.setAttribute('aria-label', paused ? 'Resume timer' : 'Pause timer');
    btnBreakPause.setAttribute('aria-label', paused ? 'Resume break timer' : 'Pause break timer');
  }

  function startWorkout(settings) {
    config = { ...settings };
    saveSettings(config);

    ensureAudioContext();
    phases = buildPhases(config);
    currentPhaseIndex = 0;
    isRunning = true;
    setPausedState(false);

    requestWakeLock();
    enterPhase(0);
    if (isRunning) {
      startTickLoops();
    }
  }

  function enterPhase(index) {
    currentPhaseIndex = index;
    const phase = phases[index];
    const nextPhase = phases[index + 1] || null;

    lastCountdownCue = null;
    remainingMs = phase.durationSec * 1000;
    phaseEndTime = performance.now() + remainingMs;

    if (phase.type === 'break') {
      showView('break');
      setThemeColor('break');
      breakView.dataset.complete = phase.durationSec <= 0 ? 'true' : 'false';

      if (phase.durationSec <= 0) {
        finishBreak();
        return;
      }

      breakBadge.textContent = `${phase.totalRounds} ${phase.totalRounds === 1 ? 'ROUND' : 'ROUNDS'} DONE`;
      breakPhaseLabel.textContent = 'TAKE A BREAK';
      btnBreakPause.hidden = false;
      playCue('break');
      renderBreakTick(remainingMs, phase.durationSec);
      return;
    }

    // Active 2/3 + 1/3 split view
    showView('timer');
    timerView.dataset.phase = phase.type;
    setThemeColor(phase.type);

    if (phase.type === 'get_ready') {
      roundBadge.textContent = `${phase.totalRounds} ${phase.totalRounds === 1 ? 'ROUND' : 'ROUNDS'}`;
      currentPhaseLabel.textContent = 'GET READY';
    } else if (phase.type === 'hang') {
      roundBadge.textContent = `ROUND ${phase.round} / ${phase.totalRounds}`;
      currentPhaseLabel.textContent = 'HANG';
      playCue('hang');
    } else if (phase.type === 'rest') {
      roundBadge.textContent = `ROUND ${phase.round} / ${phase.totalRounds}`;
      currentPhaseLabel.textContent = 'REST';
      playCue('rest');
    }

    renderNextPanel(nextPhase);
    renderActiveTick(remainingMs, phase.durationSec);
  }

  function renderNextPanel(nextPhase) {
    if (!nextPhase) {
      panelNext.dataset.nextTone = 'blue';
      nextPhaseLabel.textContent = 'DONE';
      nextPhaseDetail.textContent = 'Workout complete';
      return;
    }

    if (nextPhase.type === 'hang') {
      panelNext.dataset.nextTone = 'red';
      nextPhaseLabel.textContent = 'HANG';
      nextPhaseDetail.textContent = `${formatDurationCompact(nextPhase.durationSec)} · Round ${nextPhase.round} of ${nextPhase.totalRounds}`;
    } else if (nextPhase.type === 'rest') {
      panelNext.dataset.nextTone = 'green';
      nextPhaseLabel.textContent = 'REST';
      nextPhaseDetail.textContent = `${formatDurationCompact(nextPhase.durationSec)} · Before Round ${nextPhase.round + 1}`;
    } else if (nextPhase.type === 'break') {
      panelNext.dataset.nextTone = 'blue';
      nextPhaseLabel.textContent = 'BREAK';
      nextPhaseDetail.textContent = nextPhase.durationSec > 0
        ? `${formatDurationCompact(nextPhase.durationSec)} · Island rest`
        : 'All rounds complete';
    }
  }

  function applyCountdownScale(el, text) {
    el.classList.toggle('is-long-number', text.length >= 4 && text.length < 6);
    el.classList.toggle('is-very-long-number', text.length >= 6);
  }

  function renderActiveTick(ms, durationSec) {
    const displayStr = formatCountdownSeconds(ms, durationSec);
    currentCountdown.textContent = displayStr;
    applyCountdownScale(currentCountdown, displayStr);

    const secsLeft = Math.ceil(ms / 1000);
    if (isPaused) {
      currentSubtext.textContent = 'paused';
    } else if (durationSec >= 60) {
      currentSubtext.textContent = `${formatClock(secsLeft)} · seconds`;
    } else {
      currentSubtext.textContent = secsLeft === 1 ? 'second' : 'seconds';
    }

    const ratio = durationSec > 0 ? Math.max(0, Math.min(1, ms / (durationSec * 1000))) : 0;
    phaseProgressBar.style.transform = `scaleX(${ratio})`;
  }

  function renderBreakTick(ms, durationSec) {
    const displayStr = formatCountdownSeconds(ms, durationSec);
    breakCountdown.textContent = displayStr;
    applyCountdownScale(breakCountdown, displayStr);

    const secsLeft = Math.ceil(ms / 1000);
    if (isPaused) {
      breakSubtext.textContent = 'paused';
    } else if (durationSec >= 60) {
      breakSubtext.textContent = `${formatClock(secsLeft)} remaining`;
    } else {
      breakSubtext.textContent = secsLeft === 1 ? '1 second remaining' : `${secsLeft} seconds remaining`;
    }

    const ratio = durationSec > 0 ? Math.max(0, Math.min(1, ms / (durationSec * 1000))) : 0;
    breakProgressBar.style.transform = `scaleX(${ratio})`;
  }

  function finishBreak() {
    stopTickLoops();
    isRunning = false;
    setPausedState(false);
    releaseWakeLock();

    breakView.dataset.complete = 'true';
    breakBadge.textContent = 'SESSION COMPLETE';
    breakPhaseLabel.textContent = 'BREAK OVER';
    breakCountdown.textContent = '0';
    breakSubtext.textContent = 'Ready for your next set';
    breakProgressBar.style.transform = 'scaleX(0)';
    btnBreakPause.hidden = true;
    playCue('complete');
  }

  function tick() {
    if (!isRunning || isPaused) return;

    const phase = phases[currentPhaseIndex];
    if (!phase) {
      stopWorkout();
      return;
    }

    const now = performance.now();
    remainingMs = Math.max(0, phaseEndTime - now);

    // 3-2-1 audio countdown cue
    const wholeSecsLeft = Math.ceil(remainingMs / 1000);
    if (
      wholeSecsLeft >= 1 &&
      wholeSecsLeft <= 3 &&
      wholeSecsLeft < phase.durationSec &&
      wholeSecsLeft !== lastCountdownCue
    ) {
      lastCountdownCue = wholeSecsLeft;
      playCue('tick');
    }

    if (remainingMs <= 0) {
      if (currentPhaseIndex + 1 < phases.length) {
        enterPhase(currentPhaseIndex + 1);
      } else {
        finishBreak();
      }
      return;
    }

    if (phase.type === 'break') {
      renderBreakTick(remainingMs, phase.durationSec);
    } else {
      renderActiveTick(remainingMs, phase.durationSec);
    }
  }

  function rafLoop() {
    tick();
    if (isRunning && !isPaused) {
      rafId = requestAnimationFrame(rafLoop);
    }
  }

  function startTickLoops() {
    stopTickLoops();
    rafId = requestAnimationFrame(rafLoop);
    // Fallback interval ensures phase transitions still fire if backgrounded
    fallbackIntervalId = window.setInterval(tick, 120);
  }

  function stopTickLoops() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (fallbackIntervalId !== null) {
      clearInterval(fallbackIntervalId);
      fallbackIntervalId = null;
    }
  }

  function togglePause() {
    if (!isRunning) return;
    const phase = phases[currentPhaseIndex];
    if (!phase) return;

    if (!isPaused) {
      remainingMs = Math.max(0, phaseEndTime - performance.now());
      setPausedState(true);
      stopTickLoops();
      releaseWakeLock();
      if (phase.type === 'break') {
        renderBreakTick(remainingMs, phase.durationSec);
      } else {
        renderActiveTick(remainingMs, phase.durationSec);
      }
    } else {
      phaseEndTime = performance.now() + remainingMs;
      setPausedState(false);
      requestWakeLock();
      startTickLoops();
    }
  }

  function stopWorkout() {
    stopTickLoops();
    isRunning = false;
    setPausedState(false);
    releaseWakeLock();
    showView('setup');
    setThemeColor('setup');
    updateSummary();
  }

  // =========================================================================
  // Event Listeners
  // =========================================================================

  timerForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const validated = readAndValidateInputs();
    if (!validated) return;
    startWorkout(validated);
  });

  Object.values(inputs).forEach((inputEl) => {
    inputEl.addEventListener('input', () => {
      clearErrors();
      updateSummary();
    });

    // Select full value on focus for effortless replacement on mobile
    inputEl.addEventListener('focus', () => {
      inputEl.select();
    });
  });

  soundButtons.forEach((btn) => {
    if (btn) btn.addEventListener('click', toggleSound);
  });

  btnPause.addEventListener('click', togglePause);
  btnStop.addEventListener('click', stopWorkout);

  btnBreakPause.addEventListener('click', togglePause);
  btnBreakStop.addEventListener('click', stopWorkout);

  btnGoAgain.addEventListener('click', () => {
    startWorkout(config);
  });

  btnEdit.addEventListener('click', stopWorkout);

  // Keyboard shortcuts for convenience on desktop/tablets
  document.addEventListener('keydown', (event) => {
    if (appEl.dataset.view === 'setup') return;
    if (event.code === 'Space') {
      event.preventDefault();
      if (isRunning) togglePause();
    } else if (event.code === 'Escape') {
      event.preventDefault();
      stopWorkout();
    }
  });

  // =========================================================================
  // Initialize
  // =========================================================================

  syncSoundButtons();
  populateInputs(config);
  setThemeColor('setup');
})();
