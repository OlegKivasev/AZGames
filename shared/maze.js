import {
  MAZE_MIN_COLS,
  MAZE_MAX_COLS,
  MAZE_MIN_ROWS,
  MAZE_MAX_ROWS,
  PLAY_AREA_MAX_W,
  PLAY_AREA_MAX_H,
  WALL_THICKNESS_RATIO,
  DESTRUCTIBLE_WALL_HP,
  DESTRUCTIBLE_WALL_CHANCE,
} from './constants.js';

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Generates an AZ v2.1 style rectangular maze with loops, occasional 1x1 pillars,
 * and guaranteed connectivity across all playable cells.
 * Optional opts.destructibleWalls marks a subset of interior walls as cracked/destructible (Arcade AZ-21).
 */
export function generateMaze(preferredCols = null, preferredRows = null, opts = {}) {
  const cols = preferredCols || randInt(MAZE_MIN_COLS, MAZE_MAX_COLS);
  const rows = preferredRows || randInt(MAZE_MIN_ROWS, MAZE_MAX_ROWS);

  // Compute uniform square cell size so maze fits cleanly in play area
  const cellSize = Math.floor(Math.min(PLAY_AREA_MAX_W / cols, PLAY_AREA_MAX_H / rows));
  const width = cols * cellSize;
  const height = rows * cellSize;
  const wallThickness = Math.max(4, Math.round(cellSize * WALL_THICKNESS_RATIO));

  // hWalls[r][c]: horizontal wall at top edge of cell (r, c), r in 0..rows, c in 0..cols-1
  // vWalls[r][c]: vertical wall at left edge of cell (r, c), r in 0..rows-1, c in 0..cols
  const hWalls = Array.from({ length: rows + 1 }, () => Array(cols).fill(true));
  const vWalls = Array.from({ length: rows }, () => Array(cols + 1).fill(true));

  // Optional 0..2 closed 1x1 pillar cells (like in original AZ v2.1 screenshots)
  const blocked = Array.from({ length: rows }, () => Array(cols).fill(false));
  const totalCells = cols * rows;
  const pillarCount = totalCells >= 35 ? randInt(0, 2) : (totalCells >= 24 ? randInt(0, 1) : 0);
  for (let p = 0; p < pillarCount; p++) {
    const pr = randInt(1, Math.max(1, rows - 2));
    const pc = randInt(1, Math.max(1, cols - 2));
    if (rows >= 4 && cols >= 5) {
      blocked[pr][pc] = true;
    }
  }

  // Pick a starting unblocked cell for recursive backtracker
  let startR = 0;
  let startC = 0;
  while (blocked[startR][startC]) {
    startC++;
    if (startC >= cols) { startC = 0; startR++; }
  }

  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
  const stack = [[startR, startC]];
  visited[startR][startC] = true;

  const dirs = [
    [-1, 0, 'N'],
    [1, 0, 'S'],
    [0, -1, 'W'],
    [0, 1, 'E'],
  ];

  while (stack.length > 0) {
    const [r, c] = stack[stack.length - 1];
    const neighbors = [];
    for (const [dr, dc, dir] of dirs) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !visited[nr][nc] && !blocked[nr][nc]) {
        neighbors.push([nr, nc, dir]);
      }
    }
    if (neighbors.length === 0) {
      stack.pop();
      continue;
    }
    const [nr, nc, dir] = neighbors[Math.floor(Math.random() * neighbors.length)];
    if (dir === 'N') hWalls[r][c] = false;
    else if (dir === 'S') hWalls[r + 1][c] = false;
    else if (dir === 'W') vWalls[r][c] = false;
    else if (dir === 'E') vWalls[r][c + 1] = false;

    visited[nr][nc] = true;
    stack.push([nr, nc]);
  }

  // Ensure any unvisited non-blocked cell gets connected (in case pillars isolated a cell)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!blocked[r][c] && !visited[r][c]) {
        // Connect to any adjacent visited cell, or mark blocked if completely surrounded
        let connected = false;
        for (const [dr, dc, dir] of dirs) {
          const nr = r + dr;
          const nc = c + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && visited[nr][nc]) {
            if (dir === 'N') hWalls[r][c] = false;
            else if (dir === 'S') hWalls[r + 1][c] = false;
            else if (dir === 'W') vWalls[r][c] = false;
            else if (dir === 'E') vWalls[r][c + 1] = false;
            visited[r][c] = true;
            connected = true;
            break;
          }
        }
        if (!connected) blocked[r][c] = true;
      }
    }
  }

  // Open ~18% of remaining interior walls (between unblocked cells) for classic AZ loops & chases
  const openChance = 0.18;
  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (hWalls[r][c] && !blocked[r][c] && !blocked[r - 1][c] && Math.random() < openChance) {
        hWalls[r][c] = false;
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 1; c < cols; c++) {
      if (vWalls[r][c] && !blocked[r][c] && !blocked[r][c - 1] && Math.random() < openChance) {
        vWalls[r][c] = false;
      }
    }
  }

  // Optional destructible interior walls (Arcade mode AZ-21)
  const hWallHp = Array.from({ length: rows + 1 }, (_, r) =>
    Array.from({ length: cols }, (_, c) => (hWalls[r][c] ? -1 : 0))
  );
  const vWallHp = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols + 1 }, (_, c) => (vWalls[r][c] ? -1 : 0))
  );

  if (opts?.destructibleWalls) {
    const interiorCandidates = [];
    for (let r = 1; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (hWalls[r][c] && !blocked[r][c] && !blocked[r - 1][c]) {
          interiorCandidates.push({ o: 'h', r, c });
        }
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 1; c < cols; c++) {
        if (vWalls[r][c] && !blocked[r][c] && !blocked[r][c - 1]) {
          interiorCandidates.push({ o: 'v', r, c });
        }
      }
    }
    let marked = 0;
    for (const cand of interiorCandidates) {
      if (Math.random() < DESTRUCTIBLE_WALL_CHANCE) {
        if (cand.o === 'h') hWallHp[cand.r][cand.c] = DESTRUCTIBLE_WALL_HP;
        else vWallHp[cand.r][cand.c] = DESTRUCTIBLE_WALL_HP;
        marked++;
      }
    }
    // Guarantee at least 2 destructible walls if interior walls exist
    if (marked < 2 && interiorCandidates.length > 0) {
      const shuffled = [...interiorCandidates].sort(() => Math.random() - 0.5);
      for (const cand of shuffled) {
        if (marked >= Math.min(2, interiorCandidates.length)) break;
        if (cand.o === 'h' && hWallHp[cand.r][cand.c] < 0) {
          hWallHp[cand.r][cand.c] = DESTRUCTIBLE_WALL_HP;
          marked++;
        } else if (cand.o === 'v' && vWallHp[cand.r][cand.c] < 0) {
          vWallHp[cand.r][cand.c] = DESTRUCTIBLE_WALL_HP;
          marked++;
        }
      }
    }
  }

  // Merge collinear wall segments for fast collision & crisp rendering
  const segments = buildWallSegments(cols, rows, cellSize, hWalls, vWalls, hWallHp, vWallHp);

  // Playable cells list
  const openCells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!blocked[r][c]) {
        openCells.push({
          r,
          c,
          x: (c + 0.5) * cellSize,
          y: (r + 0.5) * cellSize,
        });
      }
    }
  }

  return {
    cols,
    rows,
    cellSize,
    width,
    height,
    wallThickness,
    hWalls,
    vWalls,
    hWallHp,
    vWallHp,
    blocked,
    segments,
    openCells,
  };
}

export function buildWallSegments(cols, rows, cellSize, hWalls, vWalls, hWallHp = null, vWallHp = null) {
  const segments = [];

  // Horizontal segments (merge solid collinear walls, keep destructible cells individual)
  for (let r = 0; r <= rows; r++) {
    let c = 0;
    while (c < cols) {
      if (!hWalls[r][c]) { c++; continue; }
      const hp = hWallHp?.[r]?.[c] ?? -1;
      if (hp > 0 && r > 0 && r < rows) {
        segments.push({
          x1: c * cellSize,
          y1: r * cellSize,
          x2: (c + 1) * cellSize,
          y2: r * cellSize,
          orientation: 'h',
          isBorder: false,
          r,
          c,
          hp,
          maxHp: DESTRUCTIBLE_WALL_HP,
          destructible: true,
        });
        c++;
        continue;
      }
      const startC = c;
      while (c < cols && hWalls[r][c] && !((hWallHp?.[r]?.[c] ?? -1) > 0 && r > 0 && r < rows)) c++;
      segments.push({
        x1: startC * cellSize,
        y1: r * cellSize,
        x2: c * cellSize,
        y2: r * cellSize,
        orientation: 'h',
        isBorder: r === 0 || r === rows,
      });
    }
  }

  // Vertical segments (merge solid collinear walls, keep destructible cells individual)
  for (let c = 0; c <= cols; c++) {
    let r = 0;
    while (r < rows) {
      if (!vWalls[r][c]) { r++; continue; }
      const hp = vWallHp?.[r]?.[c] ?? -1;
      if (hp > 0 && c > 0 && c < cols) {
        segments.push({
          x1: c * cellSize,
          y1: r * cellSize,
          x2: c * cellSize,
          y2: (r + 1) * cellSize,
          orientation: 'v',
          isBorder: false,
          r,
          c,
          hp,
          maxHp: DESTRUCTIBLE_WALL_HP,
          destructible: true,
        });
        r++;
        continue;
      }
      const startR = r;
      while (r < rows && vWalls[r][c] && !((vWallHp?.[r]?.[c] ?? -1) > 0 && c > 0 && c < cols)) r++;
      segments.push({
        x1: c * cellSize,
        y1: startR * cellSize,
        x2: c * cellSize,
        y2: r * cellSize,
        orientation: 'v',
        isBorder: c === 0 || c === cols,
      });
    }
  }

  return segments;
}

/**
 * Destroys a single interior wall section (never outer borders) and updates segments & openCells.
 */
export function destroyWallCell(maze, orientation, r, c) {
  if (!maze) return null;
  if (orientation === 'h') {
    if (r <= 0 || r >= maze.rows || c < 0 || c >= maze.cols || !maze.hWalls[r][c]) return null;
    maze.hWalls[r][c] = false;
    if (maze.hWallHp) maze.hWallHp[r][c] = 0;
    for (const adjR of [r - 1, r]) {
      if (maze.blocked[adjR][c]) {
        maze.blocked[adjR][c] = false;
        maze.openCells.push({ r: adjR, c, x: (c + 0.5) * maze.cellSize, y: (adjR + 0.5) * maze.cellSize });
      }
    }
    maze.segments = buildWallSegments(maze.cols, maze.rows, maze.cellSize, maze.hWalls, maze.vWalls, maze.hWallHp, maze.vWallHp);
    return {
      changed: true,
      destroyed: true,
      orientation: 'h',
      r,
      c,
      x: (c + 0.5) * maze.cellSize,
      y: r * maze.cellSize,
    };
  }
  if (orientation === 'v') {
    if (c <= 0 || c >= maze.cols || r < 0 || r >= maze.rows || !maze.vWalls[r][c]) return null;
    maze.vWalls[r][c] = false;
    if (maze.vWallHp) maze.vWallHp[r][c] = 0;
    for (const adjC of [c - 1, c]) {
      if (maze.blocked[r][adjC]) {
        maze.blocked[r][adjC] = false;
        maze.openCells.push({ r, c: adjC, x: (adjC + 0.5) * maze.cellSize, y: (r + 0.5) * maze.cellSize });
      }
    }
    maze.segments = buildWallSegments(maze.cols, maze.rows, maze.cellSize, maze.hWalls, maze.vWalls, maze.hWallHp, maze.vWallHp);
    return {
      changed: true,
      destroyed: true,
      orientation: 'v',
      r,
      c,
      x: c * maze.cellSize,
      y: (r + 0.5) * maze.cellSize,
    };
  }
  return null;
}

/**
 * Applies damage to a wall segment hit at (hitX, hitY).
 * If breakSolid is true (Wallbreaker / Golden), destroys any single interior wall section immediately.
 * Outer border walls are always preserved.
 */
export function damageWallAtSegment(maze, seg, hitX, hitY, damage = 1, breakSolid = false) {
  if (!maze || !seg || seg.isBorder) {
    return { changed: false, destroyed: false, hitBorder: !!seg?.isBorder };
  }
  const cs = maze.cellSize;
  let r, c;
  if (seg.destructible) {
    r = seg.r;
    c = seg.c;
  } else if (seg.orientation === 'h') {
    r = Math.round(seg.y1 / cs);
    c = Math.max(0, Math.min(maze.cols - 1, Math.floor(hitX / cs)));
  } else {
    c = Math.round(seg.x1 / cs);
    r = Math.max(0, Math.min(maze.rows - 1, Math.floor(hitY / cs)));
  }

  if (seg.orientation === 'h') {
    if (r <= 0 || r >= maze.rows || !maze.hWalls[r]?.[c]) {
      return { changed: false, destroyed: false, hitBorder: r <= 0 || r >= maze.rows };
    }
    if (breakSolid) return destroyWallCell(maze, 'h', r, c);
    const hp = maze.hWallHp?.[r]?.[c] ?? -1;
    if (hp > 0) {
      const nextHp = hp - damage;
      if (nextHp <= 0) return destroyWallCell(maze, 'h', r, c);
      maze.hWallHp[r][c] = nextHp;
      maze.segments = buildWallSegments(maze.cols, maze.rows, cs, maze.hWalls, maze.vWalls, maze.hWallHp, maze.vWallHp);
      return {
        changed: true,
        destroyed: false,
        hp: nextHp,
        orientation: 'h',
        r,
        c,
        x: (c + 0.5) * cs,
        y: r * cs,
      };
    }
  } else {
    if (c <= 0 || c >= maze.cols || !maze.vWalls[r]?.[c]) {
      return { changed: false, destroyed: false, hitBorder: c <= 0 || c >= maze.cols };
    }
    if (breakSolid) return destroyWallCell(maze, 'v', r, c);
    const hp = maze.vWallHp?.[r]?.[c] ?? -1;
    if (hp > 0) {
      const nextHp = hp - damage;
      if (nextHp <= 0) return destroyWallCell(maze, 'v', r, c);
      maze.vWallHp[r][c] = nextHp;
      maze.segments = buildWallSegments(maze.cols, maze.rows, cs, maze.hWalls, maze.vWalls, maze.hWallHp, maze.vWallHp);
      return {
        changed: true,
        destroyed: false,
        hp: nextHp,
        orientation: 'v',
        r,
        c,
        x: c * cs,
        y: (r + 0.5) * cs,
      };
    }
  }
  return { changed: false, destroyed: false, hitBorder: false };
}

/**
 * BFS shortest path from (startR, startC) to (goalR, goalC) returning array of {r, c} cells
 * including start and goal. Used by Homing Missile and Bot AI.
 */
export function findCellPath(maze, startR, startC, goalR, goalC) {
  const { rows, cols, hWalls, vWalls, blocked } = maze;
  if (
    startR < 0 || startR >= rows || startC < 0 || startC >= cols ||
    goalR < 0 || goalR >= rows || goalC < 0 || goalC >= cols
  ) {
    return null;
  }
  if (startR === goalR && startC === goalC) {
    return [{ r: startR, c: startC }];
  }

  const total = rows * cols;
  const prev = new Int32Array(total).fill(-1);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const startIdx = startR * cols + startC;
  const goalIdx = goalR * cols + goalC;
  visited[startIdx] = 1;
  queue[tail++] = startIdx;

  while (head < tail) {
    const cur = queue[head++];
    if (cur === goalIdx) break;
    const r = (cur / cols) | 0;
    const c = cur % cols;

    // North
    if (r > 0 && !hWalls[r][c] && !blocked[r - 1][c]) {
      const ni = (r - 1) * cols + c;
      if (!visited[ni]) { visited[ni] = 1; prev[ni] = cur; queue[tail++] = ni; }
    }
    // South
    if (r < rows - 1 && !hWalls[r + 1][c] && !blocked[r + 1][c]) {
      const ni = (r + 1) * cols + c;
      if (!visited[ni]) { visited[ni] = 1; prev[ni] = cur; queue[tail++] = ni; }
    }
    // West
    if (c > 0 && !vWalls[r][c] && !blocked[r][c - 1]) {
      const ni = r * cols + (c - 1);
      if (!visited[ni]) { visited[ni] = 1; prev[ni] = cur; queue[tail++] = ni; }
    }
    // East
    if (c < cols - 1 && !vWalls[r][c + 1] && !blocked[r][c + 1]) {
      const ni = r * cols + (c + 1);
      if (!visited[ni]) { visited[ni] = 1; prev[ni] = cur; queue[tail++] = ni; }
    }
  }

  if (!visited[goalIdx]) return null;

  const path = [];
  let cur = goalIdx;
  while (cur !== -1) {
    path.push({ r: (cur / cols) | 0, c: cur % cols });
    cur = prev[cur];
  }
  path.reverse();
  return path;
}

export function worldToCell(maze, x, y) {
  const c = Math.max(0, Math.min(maze.cols - 1, Math.floor(x / maze.cellSize)));
  const r = Math.max(0, Math.min(maze.rows - 1, Math.floor(y / maze.cellSize)));
  return { r, c };
}

/**
 * Computes destination point for Teleport weapon (AZ-58):
 * Moves tank across the wall in its facing direction into the adjacent free cell.
 */
export function computeTeleportTarget(maze, x, y, angle) {
  const cs = maze.cellSize;
  const cur = worldToCell(maze, x, y);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  // Cardinal directions ordered by alignment with tank's facing angle
  const dirs = [
    { dr: 0, dc: 1, dot: cos },
    { dr: 0, dc: -1, dot: -cos },
    { dr: 1, dc: 0, dot: sin },
    { dr: -1, dc: 0, dot: -sin },
  ].sort((a, b) => b.dot - a.dot);

  // Prefer the cell directly ahead (even across a wall), falling back to adjacent free cell if facing border
  for (const d of dirs) {
    if (d.dot < -0.25) continue;
    const nr = cur.r + d.dr;
    const nc = cur.c + d.dc;
    if (nr >= 0 && nr < maze.rows && nc >= 0 && nc < maze.cols && !maze.blocked[nr][nc]) {
      return {
        r: nr,
        c: nc,
        x: (nc + 0.5) * cs,
        y: (nr + 0.5) * cs,
      };
    }
  }
  return {
    r: cur.r,
    c: cur.c,
    x: (cur.c + 0.5) * cs,
    y: (cur.r + 0.5) * cs,
  };
}
