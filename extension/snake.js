// Snake, played on a canvas while the scan runs. No dependencies.
const COLS = 20;
const TICK_MS = 110;

const KEYS = {
  ArrowUp: [0, -1], w: [0, -1], W: [0, -1],
  ArrowDown: [0, 1], s: [0, 1], S: [0, 1],
  ArrowLeft: [-1, 0], a: [-1, 0], A: [-1, 0],
  ArrowRight: [1, 0], d: [1, 0], D: [1, 0],
};

function readPalette() {
  const style = getComputedStyle(document.documentElement);
  const get = (name) => style.getPropertyValue(name).trim();
  return { surface: get('--surface'), accent: get('--accent'), food: get('--warn'), text: get('--text') };
}

// Starts the game on canvas. onScore(n) is called whenever the score changes.
// Returns { stop() } to end the game and remove its listeners.
export function startSnake(canvas, onScore = () => {}) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  const cell = size / COLS;
  const palette = readPalette();

  let snake;
  let dir;
  let queued;
  let food;
  let score;
  let state; // 'ready' | 'playing' | 'over'
  let swipeStart = null;

  function freeCells() {
    const taken = new Set(snake.map((s) => `${s.x},${s.y}`));
    const free = [];
    for (let x = 0; x < COLS; x++) {
      for (let y = 0; y < COLS; y++) {
        if (!taken.has(`${x},${y}`)) free.push({ x, y });
      }
    }
    return free;
  }

  function placeFood() {
    const free = freeCells();
    return free.length ? free[Math.floor(Math.random() * free.length)] : null;
  }

  function reset() {
    const mid = Math.floor(COLS / 2);
    snake = [{ x: mid, y: mid }, { x: mid - 1, y: mid }, { x: mid - 2, y: mid }];
    dir = [1, 0];
    queued = [1, 0];
    score = 0;
    state = 'ready';
    food = placeFood();
    onScore(score);
    draw();
  }

  function begin() {
    if (state === 'over') reset();
    if (state === 'ready') state = 'playing';
  }

  function turn([dx, dy]) {
    if (state === 'over') return;
    // Ignore a reversal straight into the snake's own neck.
    if (dx === -dir[0] && dy === -dir[1]) return;
    queued = [dx, dy];
    if (state === 'ready') state = 'playing';
  }

  function step() {
    if (state !== 'playing') return;
    dir = queued;
    const head = { x: snake[0].x + dir[0], y: snake[0].y + dir[1] };
    const eats = food && head.x === food.x && head.y === food.y;
    // The tail moves away this tick, unless the snake grows.
    const body = eats ? snake : snake.slice(0, -1);
    const hitWall = head.x < 0 || head.y < 0 || head.x >= COLS || head.y >= COLS;
    const hitSelf = body.some((s) => s.x === head.x && s.y === head.y);
    if (hitWall || hitSelf) {
      state = 'over';
      draw();
      return;
    }
    snake = [head, ...body];
    if (eats) {
      score += 1;
      onScore(score);
      food = placeFood();
      if (!food) state = 'over'; // board full
    }
    draw();
  }

  function draw() {
    ctx.fillStyle = palette.surface;
    ctx.fillRect(0, 0, size, size);

    if (food) {
      ctx.fillStyle = palette.food;
      ctx.beginPath();
      ctx.arc((food.x + 0.5) * cell, (food.y + 0.5) * cell, cell * 0.32, 0, Math.PI * 2);
      ctx.fill();
    }

    snake.forEach((s, i) => {
      ctx.globalAlpha = i === 0 ? 1 : 0.7;
      ctx.fillStyle = palette.accent;
      ctx.fillRect(s.x * cell + 1, s.y * cell + 1, cell - 2, cell - 2);
    });
    ctx.globalAlpha = 1;

    if (state !== 'playing') {
      ctx.fillStyle = palette.surface;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(0, 0, size, size);
      ctx.globalAlpha = 1;
      ctx.fillStyle = palette.text;
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.round(size / 16)}px system-ui, sans-serif`;
      const lines = state === 'over'
        ? [`Game over: ${score}`, 'Space or tap to play again']
        : ['Arrow keys or swipe to play'];
      lines.forEach((line, i) => {
        ctx.fillText(line, size / 2, size / 2 + (i - (lines.length - 1) / 2) * (size / 12));
      });
    }
  }

  function onKey(e) {
    // Keep Enter and Space working on buttons and links, e.g. Stop or Open.
    if (e.target instanceof Element && e.target.closest('button, a, input, textarea')) return;
    const d = KEYS[e.key];
    if (d) {
      e.preventDefault();
      turn(d);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      begin();
    }
  }

  function onDown(e) {
    swipeStart = { x: e.clientX, y: e.clientY };
  }

  function onUp(e) {
    if (!swipeStart) return;
    const dx = e.clientX - swipeStart.x;
    const dy = e.clientY - swipeStart.y;
    swipeStart = null;
    if (Math.hypot(dx, dy) < 20) {
      begin();
    } else if (Math.abs(dx) > Math.abs(dy)) {
      turn(dx > 0 ? [1, 0] : [-1, 0]);
    } else {
      turn(dy > 0 ? [0, 1] : [0, -1]);
    }
  }

  reset();
  window.addEventListener('keydown', onKey);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  const timer = setInterval(step, TICK_MS);

  return {
    stop() {
      clearInterval(timer);
      window.removeEventListener('keydown', onKey);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
    },
  };
}
