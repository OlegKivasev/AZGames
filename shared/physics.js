// 2D Physics & Collision utilities for AZ v2.1

export function normalizeAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function angleDiff(from, to) {
  return normalizeAngle(to - from);
}

/**
 * Closest point on segment AB to point P, plus squared distance
 */
export function closestPointOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-9) {
    t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return { cx, cy, distSq: ex * ex + ey * ey, t };
}

/**
 * Returns the 4 corners of an oriented rectangle (tank hull)
 */
export function getTankCorners(x, y, angle, halfLen, halfWid) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const fx = cos * halfLen;
  const fy = sin * halfLen;
  const rx = -sin * halfWid;
  const ry = cos * halfWid;
  return [
    { x: x + fx + rx, y: y + fy + ry },
    { x: x + fx - rx, y: y + fy - ry },
    { x: x - fx - rx, y: y - fy - ry },
    { x: x - fx + rx, y: y - fy + ry },
  ];
}

/**
 * Point/circle vs Tank OBB collision check
 */
export function circleHitsTank(cx, cy, radius, tank, halfLen, halfWid) {
  const dx = cx - tank.x;
  const dy = cy - tank.y;
  const cos = Math.cos(-tank.angle);
  const sin = Math.sin(-tank.angle);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;

  const clampedX = Math.max(-halfLen, Math.min(halfLen, localX));
  const clampedY = Math.max(-halfWid, Math.min(halfWid, localY));
  const distX = localX - clampedX;
  const distY = localY - clampedY;
  return distX * distX + distY * distY <= radius * radius;
}

/**
 * Segment AB vs Tank OBB intersection (used by Laser beam)
 */
export function segmentHitsTank(x1, y1, x2, y2, tank, halfLen, halfWid, pad = 0) {
  // Transform segment into tank local coordinates
  const cos = Math.cos(-tank.angle);
  const sin = Math.sin(-tank.angle);

  const dx1 = x1 - tank.x;
  const dy1 = y1 - tank.y;
  const lx1 = dx1 * cos - dy1 * sin;
  const ly1 = dx1 * sin + dy1 * cos;

  const dx2 = x2 - tank.x;
  const dy2 = y2 - tank.y;
  const lx2 = dx2 * cos - dy2 * sin;
  const ly2 = dx2 * sin + dy2 * cos;

  // Slab intersection against AABB [-hl, hl] x [-hw, hw]
  const hl = halfLen + pad;
  const hw = halfWid + pad;
  const sx = lx2 - lx1;
  const sy = ly2 - ly1;

  let tmin = 0;
  let tmax = 1;

  if (Math.abs(sx) < 1e-8) {
    if (lx1 < -hl || lx1 > hl) return null;
  } else {
    let t1 = (-hl - lx1) / sx;
    let t2 = (hl - lx1) / sx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(sy) < 1e-8) {
    if (ly1 < -hw || ly1 > hw) return null;
  } else {
    let t1 = (-hw - ly1) / sy;
    let t2 = (hw - ly1) / sy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  return tmin;
}

/**
 * Resolve Tank OBB collision against all maze wall capsules (segments with wallHalf radius).
 * Uses multi-circle approximation along tank hull + exact corner push-out for rock-solid sliding
 * without ever clipping through thin walls or getting stuck on corners.
 */
export function resolveTankWalls(tank, maze, halfLen, halfWid) {
  const wallHalf = maze.wallThickness * 0.5;

  // Represent tank hull as 3 overlapping circles along its spine + 4 corner circles
  // Spine circles have radius = halfWid, ensuring full solid body coverage
  const spineOffset = Math.max(0, halfLen - halfWid);
  const cornerRadius = Math.max(2, halfWid * 0.25);

  // Iterate 3 times so corner intersections settle completely
  for (let iter = 0; iter < 3; iter++) {
    const cos = Math.cos(tank.angle);
    const sin = Math.sin(tank.angle);

    // 3 spine circles: front, center, back
    const probes = [
      { ox: 0, oy: 0, r: halfWid },
      { ox: cos * spineOffset, oy: sin * spineOffset, r: halfWid },
      { ox: -cos * spineOffset, oy: -sin * spineOffset, r: halfWid },
    ];

    // 4 corners inset by cornerRadius so rectangular shape matches visual tank closely
    const cLen = Math.max(0, halfLen - cornerRadius);
    const cWid = Math.max(0, halfWid - cornerRadius);
    const fx = cos * cLen;
    const fy = sin * cLen;
    const rx = -sin * cWid;
    const ry = cos * cWid;
    probes.push(
      { ox: fx + rx, oy: fy + ry, r: cornerRadius },
      { ox: fx - rx, oy: fy - ry, r: cornerRadius },
      { ox: -fx + rx, oy: -fy + ry, r: cornerRadius },
      { ox: -fx - rx, oy: -fy - ry, r: cornerRadius },
    );

    let moved = false;
    for (const seg of maze.segments) {
      // Quick AABB reject against segment
      const pad = halfLen + wallHalf + 2;
      const minX = Math.min(seg.x1, seg.x2) - pad;
      const maxX = Math.max(seg.x1, seg.x2) + pad;
      const minY = Math.min(seg.y1, seg.y2) - pad;
      const maxY = Math.max(seg.y1, seg.y2) + pad;
      if (tank.x < minX || tank.x > maxX || tank.y < minY || tank.y > maxY) continue;

      for (const p of probes) {
        const px = tank.x + p.ox;
        const py = tank.y + p.oy;
        const minDist = p.r + wallHalf;
        const res = closestPointOnSegment(px, py, seg.x1, seg.y1, seg.x2, seg.y2);
        if (res.distSq < minDist * minDist) {
          const dist = Math.sqrt(res.distSq);
          let nx, ny;
          if (dist > 1e-6) {
            nx = (px - res.cx) / dist;
            ny = (py - res.cy) / dist;
          } else {
            // Exactly on segment center: push perpendicular to segment toward tank center
            if (seg.orientation === 'h') {
              nx = 0;
              ny = tank.y >= seg.y1 ? 1 : -1;
            } else {
              nx = tank.x >= seg.x1 ? 1 : -1;
              ny = 0;
            }
          }
          const push = minDist - dist;
          tank.x += nx * push;
          tank.y += ny * push;
          moved = true;
        }
      }
    }

    // Hard clamp inside outer maze bounds so tank can never escape
    const margin = halfWid + wallHalf;
    tank.x = Math.max(margin, Math.min(maze.width - margin, tank.x));
    tank.y = Math.max(margin, Math.min(maze.height - margin, tank.y));

    if (!moved) break;
  }
}

/**
 * Checks whether a tank at (x, y, angle) overlaps any maze wall
 */
export function tankOverlapsWall(x, y, angle, maze, halfLen, halfWid) {
  const wallHalf = maze.wallThickness * 0.5;
  const spineOffset = Math.max(0, halfLen - halfWid);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const probes = [
    { x, y, r: halfWid },
    { x: x + cos * spineOffset, y: y + sin * spineOffset, r: halfWid },
    { x: x - cos * spineOffset, y: y - sin * spineOffset, r: halfWid },
  ];
  for (const seg of maze.segments) {
    for (const p of probes) {
      const minDist = p.r + wallHalf - 0.5;
      const res = closestPointOnSegment(p.x, p.y, seg.x1, seg.y1, seg.x2, seg.y2);
      if (res.distSq < minDist * minDist) return true;
    }
  }
  return false;
}

/**
 * Sub-stepped bullet movement with exact mirror reflection off maze walls & endcaps.
 * Returns { bounced: boolean, bounceX, bounceY }
 */
export function stepBulletWithBounce(bullet, maze, dt) {
  const wallHalf = maze.wallThickness * 0.5;
  const minDist = bullet.radius + wallHalf;
  const speed = Math.hypot(bullet.vx, bullet.vy);
  const totalDist = speed * dt;
  const maxStep = Math.max(1.5, minDist * 0.45);
  const steps = Math.max(1, Math.ceil(totalDist / maxStep));
  const subDt = dt / steps;

  let bounced = false;
  let bounceX = bullet.x;
  let bounceY = bullet.y;
  let hitSeg = null;
  let hitX = bullet.x;
  let hitY = bullet.y;

  for (let s = 0; s < steps; s++) {
    bullet.x += bullet.vx * subDt;
    bullet.y += bullet.vy * subDt;

    // Check against wall segments
    let bestPen = 0;
    let bestNx = 0;
    let bestNy = 0;
    let bestSeg = null;
    let bestCx = bullet.x;
    let bestCy = bullet.y;

    for (const seg of maze.segments) {
      const pad = minDist + 2;
      if (
        bullet.x < Math.min(seg.x1, seg.x2) - pad ||
        bullet.x > Math.max(seg.x1, seg.x2) + pad ||
        bullet.y < Math.min(seg.y1, seg.y2) - pad ||
        bullet.y > Math.max(seg.y1, seg.y2) + pad
      ) {
        continue;
      }
      const res = closestPointOnSegment(bullet.x, bullet.y, seg.x1, seg.y1, seg.x2, seg.y2);
      if (res.distSq < minDist * minDist) {
        const dist = Math.sqrt(res.distSq);
        const pen = minDist - dist;
        if (pen > bestPen) {
          bestPen = pen;
          bestSeg = seg;
          bestCx = res.cx;
          bestCy = res.cy;
          if (dist > 1e-6) {
            bestNx = (bullet.x - res.cx) / dist;
            bestNy = (bullet.y - res.cy) / dist;
          } else if (seg.orientation === 'h') {
            bestNx = 0;
            bestNy = bullet.vy > 0 ? -1 : 1;
          } else {
            bestNx = bullet.vx > 0 ? -1 : 1;
            bestNy = 0;
          }
        }
      }
    }

    if (bestPen > 0) {
      // Push out along normal
      bullet.x += bestNx * (bestPen + 0.05);
      bullet.y += bestNy * (bestPen + 0.05);

      const dot = bullet.vx * bestNx + bullet.vy * bestNy;
      if (dot < 0) {
        bullet.vx -= 2 * dot * bestNx;
        bullet.vy -= 2 * dot * bestNy;
        if (!bounced) {
          hitSeg = bestSeg;
          hitX = bestCx;
          hitY = bestCy;
        }
        bounced = true;
        bounceX = bullet.x;
        bounceY = bullet.y;
      }
    }

    // Safety outer bounds clamp
    if (bullet.x < minDist) { bullet.x = minDist; if (bullet.vx < 0) { bullet.vx = -bullet.vx; bounced = true; } }
    if (bullet.x > maze.width - minDist) { bullet.x = maze.width - minDist; if (bullet.vx > 0) { bullet.vx = -bullet.vx; bounced = true; } }
    if (bullet.y < minDist) { bullet.y = minDist; if (bullet.vy < 0) { bullet.vy = -bullet.vy; bounced = true; } }
    if (bullet.y > maze.height - minDist) { bullet.y = maze.height - minDist; if (bullet.vy > 0) { bullet.vy = -bullet.vy; bounced = true; } }
  }

  return { bounced, bounceX, bounceY, hitSeg, hitX, hitY };
}

/**
 * Raycast against maze walls with bounces — used by Laser aiming sight and Laser beam firing!
 * Returns array of points [{x, y}, ...]
 */
export function traceLaserRay(startX, startY, angle, maze, maxBounces, maxDist) {
  const wallHalf = maze.wallThickness * 0.5;
  const points = [{ x: startX, y: startY }];

  let ox = startX;
  let oy = startY;
  let dx = Math.cos(angle);
  let dy = Math.sin(angle);
  let remaining = maxDist;

  for (let bounce = 0; bounce <= maxBounces && remaining > 1; bounce++) {
    let bestT = remaining;
    let hitNx = 0;
    let hitNy = 0;
    let hitFound = false;

    for (const seg of maze.segments) {
      // Treat each wall segment as an inflated AABB (since segments are strictly axis-aligned)
      const minX = Math.min(seg.x1, seg.x2) - wallHalf;
      const maxX = Math.max(seg.x1, seg.x2) + wallHalf;
      const minY = Math.min(seg.y1, seg.y2) - wallHalf;
      const maxY = Math.max(seg.y1, seg.y2) + wallHalf;

      const hit = rayVsAABB(ox, oy, dx, dy, minX, minY, maxX, maxY, bestT);
      if (hit && hit.t > 0.5 && hit.t < bestT) {
        bestT = hit.t;
        hitNx = hit.nx;
        hitNy = hit.ny;
        hitFound = true;
      }
    }

    const ex = ox + dx * bestT;
    const ey = oy + dy * bestT;
    points.push({ x: ex, y: ey });
    remaining -= bestT;

    if (!hitFound) break;

    // Reflect direction
    const dot = dx * hitNx + dy * hitNy;
    dx = dx - 2 * dot * hitNx;
    dy = dy - 2 * dot * hitNy;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;

    // Nudge slightly off surface so next ray doesn't self-intersect
    ox = ex + hitNx * 0.6;
    oy = ey + hitNy * 0.6;
  }

  return points;
}

function rayVsAABB(ox, oy, dx, dy, minX, minY, maxX, maxY, maxT) {
  let tmin = 0;
  let tmax = maxT;
  let nx = 0;
  let ny = 0;

  if (Math.abs(dx) < 1e-8) {
    if (ox < minX || ox > maxX) return null;
  } else {
    const invD = 1 / dx;
    let t1 = (minX - ox) * invD;
    let t2 = (maxX - ox) * invD;
    let sign = -1;
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = sign;
      ny = 0;
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(dy) < 1e-8) {
    if (oy < minY || oy > maxY) return null;
  } else {
    const invD = 1 / dy;
    let t1 = (minY - oy) * invD;
    let t2 = (maxY - oy) * invD;
    let sign = -1;
    if (t1 > t2) {
      [t1, t2] = [t2, t1];
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = 0;
      ny = sign;
    }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (tmin <= 0 || tmin > maxT) return null;
  return { t: tmin, nx, ny };
}
